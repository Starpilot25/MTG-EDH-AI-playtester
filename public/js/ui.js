import { countHook } from './state.js';
// The tabletop: rendering, drag and drop, menus, dialogs and shortcuts.
import { reportHtml, reportText, wireChart, recordResult } from './report.js';
import { openProblem, openFind, renderTodo, todoClick } from './tabletools.js';
import { applyTheme, themeDoc, decorate } from './theme.js';
import { watchKnockouts, knockoutDone } from './knockout.js';
import { watchMoments } from './moments.js';
import { blockCapacity, minBlockers, maxBlockers } from './blockrules.js';
import { DB, searchTokens, imageHooks, forgetCachedCard } from './data.js';
// A card picture that doesn't load (the saved address went stale, e.g. Scryfall replaced the scan): try once more through
// Scryfall's by-name image link, and forget the saved card so the next deck load picks up the current picture.
window.cardImgError = (img) => {
  const name = img.getAttribute('alt') || '';
  if (!img.dataset.retried && name && name !== 'Face-down') {
    img.dataset.retried = '1';
    img.removeAttribute('srcset');
    const big = /\/large\//.test(img.getAttribute('src') || '');
    img.src = `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(name.split(' // ')[0])}&format=image&version=${big ? 'large' : 'normal'}`;
    try { forgetCachedCard(name); } catch (e) { /* storage blocked */ }
    return;
  }
  if (img.parentNode) img.parentNode.classList.add('noimg');
  img.remove();
};
import {
  hasSubtype, isLand, isCreature, isType, power, toughness, basePT, oracle, isPermanentCard, canBlock, canAttack, mustAttack, hasKw, face, payCostKeep, keywordChanges, abilitiesGone, tapSick,
} from './rules.js';
import {
  G, card, cardsIn, zoneOf, move, draw, log, nameTag, esc, snapshot, undo, redo, shuffle, mill, libTop,
  setLife, toBattlefield, createToken, stateBased, commanderTax, cardName, makeCard, CARD_W, CARD_H,
  STEPS, STEP_LABEL, checkLoss, untapAll, opp, freeSpot, genericTokenDef, onChange, eventQueue, isLegendary, ringLevel, RING_TEXT, restoreInPlace, sacrifice, changeLife, withReadCache, aiSlaved, handControl,
} from './state.js';
import { tapPerm, queueEvent, readCache } from './state.js';
import {
  hooks, run, playerNextStep, playerEndTurn, toggleAttacker, confirmAttacks, resolvePlayerCombat, beginTurn, attackTax, attackTaxOf,
} from './game.js';
import { aiChooser, aiMaybeCounter, aiMaybeCounterTrigger, aiPay, aiEnv, seatChoosers, chooserFor } from './ai.js';
import {
  manaSources, castOptions, castSpell, castFree, timingOk, effectiveCost, displayCost, manaLifeGain, topAccess, gyLandsOk, isLibraryTop, landOptions, landsFrom, linkedOk, playLand, landsAllowed, applyPayment, poolSym, tagPoolSym,
  castOnlyWhy, sorceryTime, activateAbility, useZoneAbility, unblockedAttackers, turnFaceUp, companionToHand, loyaltyUsesLeft, instantLoyalty,
  xPays,
} from './cast.js';
import { T, fire, settle, triggersOf } from './triggers.js';
import { DUNGEONS, venture, takeInitiative } from './dungeon.js';
import {
  Cancelled, activatedAbilities, usedUp, zoneAbilities, predictTargets, counterHasTarget,
} from './effects.js';
import { payCost, totalMana, sculptors, SECTORS, SECTOR_SIGN, manaAbility, tapFodder } from './rules.js';
import { seats, isAI } from './state.js';
import { isPlayer, multiplayer, seatName } from './state.js';
import { opponents, goadersOf } from './state.js';
import { livingSeats, nextSeat } from './state.js';
import { addCounters } from './state.js';
import { seatNameCap, seatPoss } from './state.js';
import { askTarget, currentPrompt, takePrompt, dropPrompts } from './prompts.js';
import { castBan, landBan, costBan } from './bans.js';

// Boards can be popped out into their own windows; lookups search those windows too.
const popouts = new Map(); // pid -> { win, doc }
const popDocs = () => [...popouts.values()].map((x) => x.doc).filter((d) => d && d.defaultView && !d.defaultView.closed);
const $ = (sel, root = document) => root.querySelector(sel) || (root === document ? popDocs().map((d) => d.querySelector(sel)).find(Boolean) || null : null);
const $$ = (sel, root = document) => (root === document ? [document, ...popDocs()].flatMap((d) => [...d.querySelectorAll(sel)]) : [...root.querySelectorAll(sel)]);
let menuDoc = document;

let hoverIid = null;
let pendingRespond = null;
let pendingRespondIid = null; // the spell the AI is waiting on you to respond to
let pendingBlocks = null;
let revealAiHand = false;
let logScrolledUp = false;

// ------------------------------------------------------------ helpers
function act(fn) {
  snapshot();
  fn();
  stateBased();
  render();
  refreshViewer();
  settle(); // dies / landfall triggers from what you just did
}

// the same for something that asks you to choose (a dungeon, a room)
async function actAsync(fn) {
  snapshot();
  try {
    await fn();
  } catch (e) {
    if (!(e instanceof Cancelled)) console.error(e);
  }
  stateBased();
  render();
  refreshViewer();
  settle();
}

function isMine(c) {
  return c && ((c.zone === 'battlefield' ? c.controller : c.owner) === 'p');
}

function imgOf(c, large = false) {
  if (c.faceDown) return null;
  const f = DB[c.def].faces[c.face || 0];
  return large ? f.imgLarge || f.img : f.img;
}

function manaSymbols(cost) {
  return String(cost || '')
    .replace(/\{([^}]+)\}/g, (m, s) => `<span class="ms ms-${s.replace('/', '').toLowerCase()}">${s}</span>`);
}

// cards exiled face down by the AI (Expensive Taste, Gonti, Black Cat…) stay hidden from you
const hiddenFromMe = (c) => c && c.zone === 'exile' && c.hiddenExile && c.hiddenExile !== 'p';
// devotion: colored mana symbols in the mana costs of permanents a player controls (hybrid counts once for either color)
function devotionOf(pid) {
  const perms = cardsIn(pid, 'battlefield').filter((x) => !x.faceDown);
  return (...cols) => {
    let k = 0;
    for (const x of perms) {
      const f = DB[x.def].faces[x.face || 0] || DB[x.def].faces[0];
      for (const mm of ((f && f.manaCost) || DB[x.def].manaCost || '').matchAll(/\{([^}]+)\}/g)) if (cols.some((y) => mm[1].includes(y))) k++;
    }
    return k;
  };
}
// who goaded it, for the badge ("you", "the AI", "AI 2 and AI 3")
const goaderNames = (c) => ((multiplayer() ? goadersOf(c) : [c.goaded.by]).map((k) => (k === 'p' ? 'you' : multiplayer() ? seatName(k) : 'the AI')).join(' and ') || 'nobody');
// Scryfall's 'normal' scan is 488px wide but cards are drawn ~90px wide: on a normal-DPI screen the browser
// shrinks it so far that the art turns grainy. Offer the 146px 'small' scan too and let the browser pick
// (small on 1x screens, normal on high-DPI screens or very large boards).
function srcset(src) {
  if (!/cards\.scryfall\.io\/normal\//.test(src)) return '';
  return ` srcset="${src.replace('/normal/', '/small/')} 146w, ${src} 488w" sizes="(min-width: 2200px) 160px, 100px"`;
}

function cardHTML(c, opts = {}) {
  if (hiddenFromMe(c)) c = { ...c, faceDown: true };
  const d = DB[c.def];
  const f = d.faces[c.face || 0];
  const src = imgOf(c);
  const cls = ['card'];
  if (c.tapped) cls.push('tapped');
  if (c.faceDown) cls.push('facedown');
  if (c.token) cls.push('token');
  if (opts.small) cls.push('small');
  if (opts.stacked) cls.push('stacked');
  const cb = G.s.combat;
  if (cb && cb.attackers.includes(c.iid)) cls.push('attacking');
  else if (cb && cb.by === 'p' && cb.stage === 'declare' && c.controller === 'p' && c.zone === 'battlefield' && canAttack(c)) cls.push('can-attack');
  if (cb && Object.values(cb.blocks).some((b) => b.includes(c.iid))) cls.push('blocking');
  if (cb && cb.selected === c.iid) cls.push('selected');
  if ((G.s.stack && G.s.stack.iid === c.iid) || (G.s.pstack && G.s.pstack.iid === c.iid)) cls.push('on-stack');
  if (respondable(c)) cls.push('playable');
  if (G.s && ((G.s.stack && (G.s.stack.targets || []).some((t) => t.iid === c.iid)) || (G.s.pstack && (G.s.pstack.targets || []).some((t) => t.iid === c.iid)))) cls.push('stack-target');
  if (currentPrompt() && currentPrompt().req.candidates.includes(c.iid)) cls.push('targetable');
  if (currentPrompt() && currentPrompt().req.src && currentPrompt().req.src.iid === c.iid) cls.push('source');
  const style = opts.abs ? `style="left:${c.x}px;top:${c.y}px"` : '';
  let inner = src && !opts.textOnly
    ? `<img src="${src}"${srcset(src)} alt="${esc(f.name)}" draggable="false" loading="lazy" onerror="cardImgError(this)">`
    : '';
  const typeShort = (f.typeLine || '').replace(/^Legendary /, '');
  inner += `<div class="ctext"><div class="ctop"><b>${esc(c.faceDown ? 'Face-down' : f.name)}</b><span>${c.faceDown ? '' : manaSymbols(f.manaCost)}</span></div><div class="ctype">${esc(c.faceDown ? '' : typeShort)}</div><div class="cora">${esc(c.faceDown ? '' : (f.oracle || '').slice(0, 160))}</div></div>`;
  if (!src || opts.textOnly) cls.push('noimg');
  // badges
  const badges = [];
  const counters = c.counters || {};
  for (const [k, v] of Object.entries(counters)) {
    if (!v) continue;
    if (k === '+1/+1') badges.push(`<span class="badge plus">+${v}/+${v}</span>`);
    else if (k === '-1/-1') badges.push(`<span class="badge minus">−${v}/−${v}</span>`);
    else if (k === 'loyalty') badges.push(`<span class="badge loyal">${v}</span>`);
    else badges.push(`<span class="badge misc" title="${esc(k)}">${esc(k.slice(0, 6))} ${v}</span>`);
  }
  if (c.zone === 'battlefield' && isCreature(c)) {
    const p = power(c);
    const t = toughness(c);
    const b = basePT(c);
    const mod = p !== b.p || t !== b.t || c.damage;
    badges.push(`<span class="pt ${mod ? 'mod' : ''} ${c.damage ? 'hurt' : ''}">${p}/${t - (c.damage || 0)}${c.damage ? '' : ''}</span>`);
  }
  if (c.zone === 'battlefield') {
    const tx = attackTaxOf(c);
    if (tx && tx.label) badges.push(`<span class="badge tax" title="Attacking ${seatName(c.controller)}${tx.andPws ? ' or ' + (c.controller === 'p' ? 'your' : 'its') + ' planeswalkers' : ''} costs ${tx.label} per creature">⚔ ${tx.label} each</span>`);
  }
  // a spell in your hand or command zone whose cost is changed right now (Goreclaw, cost reducers, taxes): show what you'd pay
  if (c.zone === 'hand' && c.owner === 'p' && G.s && !opts.small) {
    try {
      const o = castOptions('p', c).find((x) => x.cost && !x.free);
      const shown = o && displayCost('p', c, o);
      if (o && shown !== o.cost) badges.push(`<span class="badge cost" title="Costs ${esc(shown)} to cast right now (printed ${esc(o.cost)})">${manaSymbols(shown)}</span>`);
    } catch (e) {
      /* cost display is best-effort */
    }
  }
  if (c.pacifiedBy) badges.push('<span class="badge lock" title="Can\'t attack or block">⛓</span>');
  if (c.zone === 'battlefield' && c.goaded && isCreature(c)) badges.push(`<span class="badge goad" title="Goaded by ${goaderNames(c)}: attacks each combat if able, and attacks a player other than ${goaderNames(c)} if able. Lasts until ${c.goaded.until > 9999 ? 'the end of the game' : c.goaded.by === 'p' ? 'your next turn' : "the AI's next turn"}.">⚑ Goaded</span>`);
  // Auras and Equipment: what they're attached to; a creature: what's attached to it
  if (c.zone === 'battlefield' && G.s) {
    const host = c.attachedTo && card(c.attachedTo);
    if (host && host.zone === 'battlefield') {
      const hn = cardName(host);
      badges.push(`<span class="badge attached" title="${isType(c, 'Equipment') ? 'Equipping' : 'Enchanting'} ${esc(hn)}${host.controller !== c.controller ? (host.controller === 'p' ? ' (yours)' : " (the AI's)") : ''}">↳ ${esc(hn.split(/[ ,]/)[0].slice(0, 12))}</span>`);
    }
    const on = attachmentsOf(c.iid);
    if (on.length) badges.push(`<span class="badge att-list" title="Attached: ${esc(on.map((a) => cardName(a)).join(', '))}">🔗${on.length > 1 ? on.length : ''}</span>`);
  }
  // keywords it gained (Auras, Equipment, anthems, counters, pump spells) or lost
  if (c.zone === 'battlefield' && !c.faceDown) {
    const KW_SHORT = { flying: 'Fly', 'first strike': '1st', 'double strike': '2x', deathtouch: 'DT', lifelink: 'Link', trample: 'Trmp', vigilance: 'Vig', haste: 'Hst', reach: 'Rch', menace: 'Men', hexproof: 'Hex', indestructible: 'Ind', shroud: 'Shroud', defender: 'Def', infect: 'Infect', wither: 'Wither' };
    const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
    const { gained, lost } = keywordChanges(c);
    if (gained.length) {
      const short = gained.map((k) => KW_SHORT[k] || (/^protection from (\w+)/.test(k) ? 'Pro ' + k.match(/^protection from (\w+)/)[1] : cap(k)));
      badges.push(`<span class="badge kwgain" title="Gained: ${esc(gained.map(cap).join(', '))}">+${esc(short.length > 4 ? short.slice(0, 3).join(' ') + ' +' + (short.length - 3) : short.join(' '))}</span>`);
    }
    if (abilitiesGone(c)) badges.push('<span class="badge kwlost" title="Has lost all its abilities">⊘ blank</span>');
    else if (lost.length) badges.push(`<span class="badge kwlost" title="Lost: ${esc(lost.map(cap).join(', '))}">−${esc(lost.map((k) => KW_SHORT[k] || cap(k)).join(' '))}</span>`);
  }
  // the Ring-bearer, and how many of the Ring's abilities it has
  {
    const rl = ringLevel(c);
    if (rl) {
      const tip = `Ring-bearer — tempted ${(G.s.players[c.controller].ringTimes || rl)} time(s), level ${rl} of 4:\n` + RING_TEXT.map((t, k) => `${k < rl ? '✓' : '·'} ${k + 1}. ${t}`).join('\n');
      badges.push(`<span class="badge ring" title="${esc(tip)}">💍 ${rl}/4</span>`);
    }
  }
  // Commander's Insignia and other "creatures you control get +1/+1 for each …" anthems: show the bonus they give right now
  if (c.zone === 'battlefield' && !c.faceDown && countHook()) {
    const am = oracle(c).match(/\b([A-Za-z ,'-]+?) (?:you control )?gets? \+(\d+)\/\+(\d+) for each ([^.\n]+)/);
    if (am && !/^(?:~|this creature|it|enchanted creature|equipped creature)$/i.test(am[1].trim()) && !new RegExp('^' + cardName(c).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i').test(am[1].trim())) {
      let n = null;
      try { n = countHook()(c.controller, am[4].trim().toLowerCase(), c.iid); } catch (e) { n = null; }
      if (typeof n === 'number') {
        const bp = n * +am[2], bt = n * +am[3];
        badges.push(`<span class="badge plus" title="${esc(am[1].trim() + (/ you control gets? \+/.test(am[0]) ? ' you control' : ''))} get +${bp}/+${bt} right now (${n} × ${esc(am[4].trim())})">+${bp}/+${bt}</span>`);
      }
    }
  }
  // Nyx Lotus, Theros gods, Karametra's Acolyte…: show the controller's current devotion
  if (c.zone === 'battlefield' && !c.faceDown && /devotion to/i.test(oracle(c))) {
    const o = oracle(c).toLowerCase();
    const W = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
    const named = [...o.matchAll(/devotion to (white|blue|black|red|green)(?: and (white|blue|black|red|green))?/g)].map((m) => [W[m[1]], m[2] && W[m[2]]].filter(Boolean));
    const any = /devotion to (?:that color|the chosen color|a color|each color|any color)/.test(o) || !named.length;
    const dev = devotionOf(c.controller);
    const groups = any ? ['W', 'U', 'B', 'R', 'G'].filter((k) => dev(k) > 0).map((k) => [k]) : named.filter((g, i, arr) => arr.findIndex((h) => h.join() === g.join()) === i);
    const parts = groups.map((g) => `${manaSymbols(g.map((k) => '{' + k + '}').join(''))}${dev(...g)}`);
    const tip = groups.length ? groups.map((g) => `devotion to ${g.map((k) => Object.keys(W).find((w) => W[w] === k)).join(' and ')}: ${dev(...g)}`).join(', ') : 'no colored mana symbols among your permanents';
    badges.push(`<span class="badge devotion" title="${esc(seatPoss(c.controller).replace(/^y/, "Y"))} ${esc(tip)}">${parts.length ? parts.join(' ') : 'Devotion 0'}</span>`);
  }
  if (c.zone === 'battlefield' && c.prepared && d.faces[1]) badges.push(`<span class="badge chosen" title="Prepared: right-click to cast a copy of ${esc(d.faces[1].name)} (${esc(d.faces[1].manaCost || '')})">✦ Prepared</span>`);
  // Unfinity: an Attraction's lights and the stickers on a card
  if (c.zone === 'battlefield' && c.lights) badges.push(`<span class="badge chosen" title="Visited when you roll one of these numbers at the start of your main phase">Lights ${c.lights.join(' ')}</span>`);
  if (c.stickers && c.stickers.length) badges.push(`<span class="badge chosen" title="${esc(c.stickers.map((x) => (x.kind === 'pt' ? x.text : `${x.kind}: ${x.text}`)).join(' / '))}">${c.stickers.length} sticker${c.stickers.length === 1 ? '' : 's'}</span>`);
  // Rooms: which doors are unlocked
  if (c.zone === 'battlefield' && c.unlocked && d.faces.length === 2)
    d.faces.forEach((x, k) => badges.push(`<span class="badge door ${c.unlocked[k] ? 'open' : 'shut'}" title="${esc(x.name)}: ${c.unlocked[k] ? 'unlocked' : 'locked — unlock it for ' + esc(x.manaCost || '{0}') + ' as a sorcery (right-click)'}">${c.unlocked[k] ? '🔓' : '🔒'} ${esc(x.name.split(' ').slice(0, 2).join(' '))}</span>`));
  // choices made as it entered (Thriving lands' color, Cavern of Souls' creature type, Serra's Emissary's card type, Sieges' mode)
  if (c.zone === 'battlefield') {
    const COLN = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
    if (c.chosenColor) badges.push(`<span class="badge chosen" title="Chosen color: ${COLN[c.chosenColor] || c.chosenColor}"><i class="cdot c-${c.chosenColor}"></i>${COLN[c.chosenColor] || c.chosenColor}</span>`);
    for (const [v, what] of [[c.chosenType, 'creature type'], [c.chosenCardType, 'card type'], [c.chosenMode, 'mode'], [c.chosenName, 'name']])
      if (v) badges.push(`<span class="badge chosen" title="Chosen ${what}: ${esc(v)}">${esc(v)}</span>`);
  }
  if (c.sector && c.zone === 'battlefield' && sculptors().length) badges.push(`<span class="badge sector" title="${c.sector} sector">${SECTOR_SIGN[c.sector]}</span>`);
  // planeswalkers: can this one still use a loyalty ability this turn?
  if (c.zone === 'battlefield' && isType(c, 'Planeswalker') && !isCreature(c) && (c.controller === G.s.active || instantLoyalty(c)) && G.s.phase === 'play') {
    const left = loyaltyUsesLeft(c);
    if (left > 0) {
      cls.push('pw-ready');
      badges.push(`<span class="badge pw-ready" title="Can use ${left > 1 ? left + ' more loyalty abilities' : 'a loyalty ability'} this turn">⚡${left > 1 ? '×' + left : ''}</span>`);
    } else badges.push('<span class="badge pw-used" title="Already used its loyalty ability this turn">✓ used</span>');
  }
  // Curses and other Auras that enchant a player: show whose they are on
  if (c.zone === 'battlefield' && c.enchantedPlayer && G.s.players[c.enchantedPlayer]) {
    const ep = c.enchantedPlayer;
    const lbl = ep === 'p' ? 'You' : multiplayer() ? seatName(ep) : 'AI';
    badges.push(`<span class="tag curse-on" title="Enchanting ${esc(ep === 'p' ? 'you' : seatName(ep))}">on ${esc(lbl.length > 12 ? lbl.split(/[ ,]/)[0] : lbl)}</span>`);
  }
  if (c.zone === 'battlefield' && c.sick && isCreature(c) && c.controller === G.s.active && !hasKw(c, 'haste') && G.s.phase === 'play')
    badges.push('<span class="badge sick" title="Summoning sick">zz</span>');
  if (cb) {
    const ai = cb.attackers.indexOf(c.iid);
    if (ai >= 0) {
      // who it's attacking: a player or a planeswalker/battle
      const tg = (cb.targets || {})[c.iid];
      const tc = tg && !isPlayer(tg) ? card(tg) : null;
      const defender = tc ? null : tg || opp(c.controller);
      const label = tc ? cardName(tc) : defender === 'p' ? 'You' : multiplayer() ? seatName(defender) : 'AI';
      badges.push(`<span class="tag atk ${tc ? 'atk-pw' : 'atk-player'}" title="Attacking ${esc(tc ? cardName(tc) : seatName(defender))}">⚔ ${ai + 1} → ${esc(label.length > 12 ? label.split(/[ ,]/)[0] : label)}</span>`);
    }
    // a planeswalker or battle being attacked
    const hitBy = cb.attackers.map((a, k) => ((cb.targets || {})[a] === c.iid ? k + 1 : 0)).filter(Boolean);
    if (hitBy.length && c.zone === 'battlefield') {
      cls.push('under-attack');
      badges.push(`<span class="tag under" title="Being attacked">⚔ ${hitBy.join(', ')}</span>`);
    }
    for (const [a, bs] of Object.entries(cb.blocks)) {
      if (bs.includes(c.iid)) badges.push(`<span class="tag blk">⛨ ${cb.attackers.indexOf(a) + 1}</span>`);
    }
  }
  if (opts.count > 1) badges.push(`<span class="badge count">×${opts.count}</span>`);
  if (c.isCommander && c.zone === 'command') {
    const tax = commanderTax(c.owner, c.iid);
    if (tax) badges.push(`<span class="badge tax">Tax +${tax}</span>`);
  }
  return `<div class="${cls.join(' ')}" data-iid="${c.iid}" ${style}>${inner}<div class="badges">${badges.join('')}</div></div>`;
}

// ------------------------------------------------------------ render
export function render() {
  if (!G.s) return;
  withReadCache(renderAll);
  // a spell or ability on the stack targeting a player: light up that player's panel
  {
    const tg = (G.s.stack && G.s.stack.targets) || [];
    for (const [pid, id] of [['p', 'my-panel'], ['ai', 'opp-panel']]) {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('stack-target-player', tg.some((t) => t.player === pid));
    }
    for (const el of $$('[data-seat-panel]')) el.classList.toggle('stack-target-player', tg.some((t) => t.player === el.dataset.seatPanel));
  }
  drawBlockLines();
  showStealNotes();
  showRingNotes();
  renderStackView();
  watchKnockouts(G.s);
  watchMoments(G.s);
}

// "your Grizzly Bears", "you", "a card in your graveyard" — what a spell or ability on the stack is aimed at
const ZONE_WORD = { graveyard: 'in graveyard', exile: 'in exile', hand: 'in hand', library: 'in library' };
function targetWords(targets) {
  return (targets || []).map((t) => {
    if (t.player) return seatName(t.player);
    const c = card(t.iid);
    if (!c) return '';
    const whose = (c.zone === 'battlefield' ? c.controller : c.owner) === 'p' ? 'your' : "the AI's";
    return `${whose} ${cardName(c)}${c.zone !== 'battlefield' && ZONE_WORD[c.zone] ? ' (' + ZONE_WORD[c.zone] + ')' : ''}`;
  }).filter(Boolean);
}

// The stack: spells and abilities waiting to resolve, top first (the next to resolve is at the top)
function renderStackView() {
  const el = document.getElementById('stackview');
  if (!el) return;
  const s = G.s;
  const items = [];
  const who_ = (pid) => (pid === 'p' ? 'You' : multiplayer() ? seatName(pid) : 'AI');
  const spellRow = (st, label) => {
    const c = onStack(st);
    if (!c) return;
    const shown = st.copyFace ? { ...c, face: st.copyFace } : c;
    const tw = targetWords(st.targets);
    items.push({ by: st.by, name: (st.copyFace ? 'Copy of ' : '') + cardName(shown), text: st.ability ? (st.trigger ? 'Triggered: ' : 'Ability: ') + st.ability : label, iid: st.iid, now: true, targets: tw });
  };
  if (s.pstack) spellRow(s.pstack, 'Spell');
  if (s.stack) spellRow(s.stack, 'Spell');
  if (s.trigNow && !(s.stack && s.stack.trigger)) items.push({ ...s.trigNow, text: 'Triggered: ' + s.trigNow.text, now: true });
  for (const t of s.trigQueue || []) items.push({ ...t, text: 'Triggered: ' + t.text });
  if (!items.length) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.hidden = false;
  el.innerHTML = `<div class="sv-head">Stack <small>${items.length} waiting · top resolves next</small></div><ol class="sv-list">${items
    .map((it) => `<li class="sv-item ${it.by === 'p' ? 'mine' : 'theirs'} ${it.now ? 'now' : ''}" ${it.iid && card(it.iid) ? `data-iid="${it.iid}"` : ''}><span class="sv-who">${who_(it.by)}</span><b>${esc(it.name)}</b><span class="sv-text">${esc(String(it.text || '').slice(0, 140))}</span>${(it.targets || []).length ? `<span class="sv-tgt">🎯 ${esc(it.targets.join(', '))}</span>` : ''}</li>`)
    .join('')}</ol>`;
}

// Could you respond right now with something in hand (an instant, flash, a counterspell)?
function canRespondNow() {
  if (!G.settings.arenaMode) return true;
  return cardsIn('p', 'hand').concat(cardsIn('p', 'command')).some((c) => castOptions('p', c).some((o) => timingOk('p', c, o) && affordable(c, o)));
}
// Your triggered ability goes on the stack: the AI may counter it
T.aiRespondTrigger = async (hit, text) => {
  const s = G.s;
  if (aiSlaved() || s.stack || s.pstack || !card(hit.src.iid)) return false;
  s.pstack = { iid: hit.src.iid, by: 'p', face: card(hit.src.iid).face || 0, ability: text, trigger: true, src: { ...card(hit.src.iid) } };
  try {
    return await aiMaybeCounterTrigger(card(hit.src.iid), text, hooks);
  } finally {
    if (G.s === s) s.pstack = null;
  }
};
// what a spell or ability on the stack came from, even when that was a token that's gone by now
const onStack = (slot) => card(slot.iid) || slot.src;
// The AI's triggered ability goes on the stack: you get to respond (or counter it) when you have something to respond with
T.announceTrigger = async (hit, text) => {
  const s = G.s;
  if (!G.settings.pauseOnAiSpells || s.stack || s.pstack || aiSlaved() || !card(hit.src.iid)) return false;
  if (!canRespondNow()) return false;
  // work out what it will target now, show it, and hold the AI to that choice when it resolves
  let tg = [];
  const by = isAI(card(hit.src.iid).controller) ? card(hit.src.iid).controller : 'ai';
  const ch = chooserFor(by);
  try {
    ch.plan = null;
    tg = await predictTargets(by, card(hit.src.iid), card(hit.src.iid).face || 0, Object.fromEntries(seats().map((k) => [k, ch])), hit.x || 0, hit.trig.text || text);
  } catch (e) {
    tg = [];
  }
  if (tg.length) ch.plan = tg.slice();
  s.stack = { iid: hit.src.iid, by, face: card(hit.src.iid).face || 0, ability: text, trigger: true, targets: tg, src: { ...card(hit.src.iid) } };
  render();
  let countered = false;
  try {
    await hooks.respond(hit.src.iid);
    countered = !!(G.s === s && s.stack && s.stack.countered);
  } finally {
    if (G.s === s) s.stack = null;
  }
  render();
  return countered;
};

// Combat: a line from each blocker to the attacker it blocks (numbered like the attack tags)
function drawBlockLines() {
  let svg = document.getElementById('block-lines');
  const cb = G.s && G.s.combat;
  const pairs = [];
  if (cb && cb.blocks) {
    for (const [aid, bs] of Object.entries(cb.blocks)) for (const bid of bs || []) pairs.push([aid, bid, cb.attackers.indexOf(aid) + 1]);
  }
  if (!pairs.length) {
    if (svg) svg.innerHTML = '';
    return;
  }
  if (!svg) {
    svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'block-lines';
    svg.setAttribute('aria-hidden', 'true');
    document.body.appendChild(svg);
  }
  const at = (iid) => {
    const el = document.querySelector(`.field .card[data-iid="${iid}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  let out = '';
  for (const [aid, bid, k] of pairs) {
    const a = at(aid);
    const b = at(bid);
    if (!a || !b) continue;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    out += `<line class="bl-line" x1="${b.x}" y1="${b.y}" x2="${a.x}" y2="${a.y}"/><circle class="bl-dot" cx="${b.x}" cy="${b.y}" r="5"/><circle class="bl-end" cx="${a.x}" cy="${a.y}" r="7"/>`;
    if (k > 0) out += `<g class="bl-num"><circle cx="${mx}" cy="${my}" r="11"/><text x="${mx}" y="${my + 4}" text-anchor="middle">${k}</text></g>`;
  }
  svg.innerHTML = out;
}
if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => G.s && drawBlockLines());
  document.addEventListener('scroll', () => G.s && drawBlockLines(), true);
}

// "The AI gained control of your Sol Ring" — a popup whenever a card changes hands
function showStealNotes() {
  const s = G.s;
  if (!s.stealNotes || !s.stealNotes.length) return;
  const wrap = $('#dialog');
  if (!wrap || !wrap.hidden) return; // don't cover a choice the player is making; try again on the next render
  const notes = s.stealNotes.splice(0).filter((n) => card(n.iid) && card(n.iid).zone === 'battlefield');
  if (!notes.length) return;
  const where = (z) => (z === 'library' ? ' library' : z === 'graveyard' ? ' graveyard' : z === 'hand' ? ' hand' : z === 'exile' ? ' exile' : '');
  const line = (n) => {
    const c = card(n.iid);
    const nm = `<b>${esc(cardName(c))}</b>`;
    return n.by === 'p' ? `You gained control of ${nm} from the AI's${where(n.fromZone) || ' battlefield'}.` : `The AI gained control of your ${nm}${n.fromZone !== 'battlefield' ? ` (from your${where(n.fromZone)})` : ''}.`;
  };
  const theirs = notes.some((n) => n.by === 'ai');
  const dlg = openDialog(`
    <span class="eyebrow">${theirs && notes.every((n) => n.by === 'ai') ? 'Stolen' : 'Gained control'}</span>
    <h3>${notes.length === 1 ? esc(cardName(card(notes[0].iid))) : `${notes.length} cards changed hands`}</h3>
    <div class="steal-cards">${notes.map((n) => `<div class="steal-card">${DB[card(n.iid).def].faces[0].img ? `<img src="${DB[card(n.iid).def].faces[card(n.iid).face || 0].img || DB[card(n.iid).def].faces[0].img}" alt="${esc(cardName(card(n.iid)))}">` : cardHTML({ ...card(n.iid), tapped: false, sick: false })}</div>`).join('')}</div>
    <p>${notes.map(line).join('<br>')}</p>
    <div class="btns"><button class="primary" id="steal-ok">OK</button></div>`, { small: notes.length === 1 });
  $('#steal-ok', dlg).addEventListener('click', () => closeDialog());
}
// The Ring tempts someone: what each of its four abilities does, which ones are active, and who carries it
function ringStatusHTML(pid) {
  const pl = G.s.players[pid];
  const rb = pl.ringBearer && card(pl.ringBearer);
  const bearer = rb && rb.zone === 'battlefield' && rb.controller === pid ? rb : null;
  const lvl = pl.ring || 0;
  return `<span class="eyebrow">The Ring tempts ${seatName(pid)}</span>
    <h3>💍 Level ${lvl} of 4${pl.ringTimes > lvl ? ` <small>(tempted ${pl.ringTimes} times)</small>` : ''}</h3>
    ${bearer ? `<div class="ring-bearer">${cardHTML({ ...bearer, tapped: false }, { small: true })}<p><b>${esc(cardName(bearer))}</b> is ${seatPoss(pid)} Ring-bearer: ${power(bearer)}/${toughness(bearer)}${bearer.tapped ? ', tapped' : ''}${bearer.attacking ? ', attacking' : ''}. It's legendary${lvl >= 1 ? " and can't be blocked by creatures with greater power" : ''}.</p></div>` : `<p class="hint">No Ring-bearer right now${pid === 'p' ? ' — you choose one the next time the Ring tempts you while you control a creature' : ''}.</p>`}
    <ol class="ring-stages">${RING_TEXT.map((t, k) => `<li class="${k < lvl ? 'on' : ''}"><span>${k < lvl ? '✓' : k + 1}</span>${esc(t)}</li>`).join('')}</ol>
    <div class="btns"><button class="primary" id="ring-ok">OK</button></div>`;
}
function openRingDialog(pid) {
  const dlg = openDialog(ringStatusHTML(pid), { small: true });
  $('#ring-ok', dlg).addEventListener('click', () => closeDialog());
}
function showRingNotes() {
  const s = G.s;
  if (!s.ringNotes || !s.ringNotes.length) return;
  const wrap = $('#dialog');
  if (!wrap || !wrap.hidden) return; // after the current choice
  const pid = s.ringNotes.splice(0).pop();
  openRingDialog(pid);
}

function renderAll() {
  const s = G.s;
  if (!s) return;
  document.querySelectorAll('.card.ghost').forEach((g) => (!drag || g !== drag.ghost) && g.remove());
  document.body.classList.toggle('pod', multiplayer()); // before the boards are measured
  renderTop();
  renderOpp();
  renderMine();
  {
    // (an older cached index.html may not have the box yet: add it to the side rail)
    let dz = $('#dungeons');
    if (!dz && $('#log')) { dz = document.createElement('div'); dz.id = 'dungeons'; $('#log').after(dz); }
    if (dz) { const h = seats().map(dungeonMap).join(''); if (dz.innerHTML !== h) dz.innerHTML = h; }
  }
  renderHand();
  renderBanner();
  renderTodo($('#byhand'));
  renderLog();
  renderPreview();
  // highlight a player who's being attacked directly
  {
    const cb = s.combat;
    for (const [pid, sel] of [['p', '#my-panel'], ['ai', '#opp-panel']]) {
      const el = $(sel);
      if (!el) continue;
      const n = cb && cb.by ? (cb.attackers || []).filter((a) => (multiplayer() ? targetPlayer((cb.targets || {})[a] || opp(cb.by)) : (cb.targets || {})[a] || opp(cb.by)) === pid).length : 0;
      el.classList.toggle('under-attack', !!n);
    }
  }
  document.body.classList.toggle('ai-turn', isAI(s.active));
  document.body.classList.toggle('target-mode', !!currentPrompt());
  document.body.classList.toggle('block-mode', !!(s.combat && isAI(s.combat.by) && pendingBlocks));
  document.body.classList.toggle('attack-mode', !!(s.combat && s.combat.by === 'p' && s.combat.stage === 'declare'));
  document.body.classList.toggle('opp-popped', popouts.has('ai'));
  document.body.classList.toggle('pod', multiplayer());
  { const rb = $('#btn-reveal'); if (rb) rb.textContent = multiplayer() ? 'AI hands' : 'AI hand'; }
  for (const d of popDocs()) d.body.className = document.body.className + ' popout-body';
  decorate(popDocs());
}

function renderTop() {
  const s = G.s;
  const steps = STEPS.map(
    (k) => `<li class="${s.step === k ? 'on' : ''} ${STEPS.indexOf(k) < STEPS.indexOf(s.step) ? 'past' : ''}">${STEP_LABEL[k]}</li>`
  ).join('');
  const who = s.phase !== 'play' ? 'Mulligans' : s.active === 'p' ? 'Your turn' : multiplayer() ? `${seatName(s.active)}'s turn` : "AI's turn";
  let next = 'Next step';
  if (s.step === 'main1') next = 'To combat';
  if (s.step === 'combat' && s.combat && s.combat.by === 'p') {
    next = s.combat.stage === 'declare' ? (s.combat.attackers.length ? `Attack (${s.combat.attackers.length})` : 'Skip combat') : s.combat.stage === 'triggers' || s.combat.stage === 'begin' ? 'Resolving…' : s.combat.stage === 'window' ? 'Continue (banner)' : 'Deal damage';
  }
  if (s.step === 'main2') next = 'To end step';
  if (s.step === 'end') next = 'Pass turn';
  const mine = s.active === 'p' && !run.aiBusy && s.phase === 'play';
  if (!mine) next = s.phase === 'play' ? (s.active === 'p' ? 'AI responding' : multiplayer() ? `${seatName(s.active)}'s turn` : "AI's turn") : 'Mulligans';
  $('#turninfo').innerHTML = `<span class="tnum" title="Your turns: ${(s.turns || {}).p || 0} · AI turns: ${(s.turns || {}).ai || 0}">T${((s.turns || {})[s.active]) || s.turn || 0}</span><span class="who ${isAI(s.active) ? s.active : 'you'}">${who}</span>`;
  $('#steps').innerHTML = steps;
  $('#btn-next').textContent = next;
  $('#btn-next').disabled = !mine;
  $('#btn-end').disabled = !mine;
  {
    const every = G.settings.everyStep !== false;
    const bs = $('#btn-steps');
    if (bs) {
      bs.classList.toggle('fast', !every);
      bs.title = every ? 'Every step: your turn stops in untap, upkeep and draw. Click to fast-forward to your main phase instead.' : 'Fast: your turn goes straight to your main phase. Click to stop at every step.';
      bs.classList.toggle('on', !every);
    }
  }
  $('#btn-undo').disabled = !G.undo.length || run.aiBusy;
  $('#btn-redo').disabled = !G.redo.length || run.aiBusy;
}

function dungeonLine(pid) {
  const pl = G.s.players[pid];
  const bits = [];
  if (G.s.initiative === pid) bits.push('<span class="init" title="Venture into Undercity at your upkeep; whoever deals combat damage to you takes it">Initiative</span>');
  if (pl.dungeon) {
    const dg = DUNGEONS[pl.dungeon.name];
    const d = dg ? dungeonDepths(dg) : null;
    const k = d ? (d.depth[pl.dungeon.room] || 0) + 1 : 0;
    bits.push(`<button class="dg" data-dungeon="${pid}" title="See the dungeon">${esc(pl.dungeon.name.replace(/ of .*/, ''))} · ${esc(pl.dungeon.room)} <small>${k}/${d ? d.rows.length : '?'}</small></button>`);
  }
  if (pl.dungeonsCompleted) bits.push(`<span class="dg-done">${pl.dungeonsCompleted} dungeon${pl.dungeonsCompleted > 1 ? 's' : ''} completed</span>`);
  return bits.length ? `<div class="dungeon-row">${bits.join('')}</div>` : '';
}

// depth of each room = longest path from the first room; rows of rooms by depth
function dungeonDepths(dg) {
  const depth = { [dg.first]: 0 };
  for (const n of dg.order) for (const nx of (dg.rooms[n] || { next: [] }).next) if (depth[n] !== undefined) depth[nx] = Math.max(depth[nx] || 0, depth[n] + 1);
  const rows = [];
  for (const n of dg.order) (rows[depth[n] || 0] = rows[depth[n] || 0] || []).push(n);
  return { depth, rows };
}

// The dungeon as a little map on the side: rooms by depth, where you are, where you can go next.
function dungeonMap(pid) {
  const pl = G.s.players[pid];
  if (!pl.dungeon) return pl.dungeonsCompleted ? `<div class="dg-map done"><div class="er-title">${pid === 'p' ? 'You have' : 'The AI has'} completed <b>${pl.dungeonsCompleted}</b> dungeon${pl.dungeonsCompleted > 1 ? 's' : ''}</div></div>` : '';
  const dg = DUNGEONS[pl.dungeon.name];
  if (!dg) return '';
  const { depth, rows } = dungeonDepths(dg);
  const here = pl.dungeon.room;
  const next = (dg.rooms[here] || { next: [] }).next;
  const visited = pl.dungeon.visited || [];
  const total = rows.length;
  const at = (depth[here] || 0) + 1;
  return `<div class="dg-map" data-dungeon="${pid}" title="Click to see every room">
    <div class="er-title">${pid === 'p' ? 'Your dungeon' : "AI's dungeon"} · ${esc(dg.name)} <b>${at}/${total}</b></div>
    ${rows.filter(Boolean).map((row) => `<div class="dg-rowmap">${row.map((n) => {
      const cls = n === here ? 'here' : next.includes(n) ? 'next' : visited.includes(n) ? 'been' : '';
      return `<span class="dg-room ${cls}" title="${esc(n)} — ${esc(dg.rooms[n].text)}">${n === here ? '◆ ' : visited.includes(n) ? '✓ ' : ''}${esc(n)}</span>`;
    }).join('')}</div>`).join('<div class="dg-arrow">↓</div>')}
    ${next.length ? '' : '<div class="dg-last">Last room — the next venture completes it</div>'}
  </div>`;
}

function dungeonDialog(pid) {
  const pl = G.s.players[pid];
  if (!pl.dungeon) return;
  const dg = DUNGEONS[pl.dungeon.name];
  openDialog(`<span class="eyebrow">${(pid === 'p' ? 'Your' : seatNameCap(pid) + "'s")} dungeon</span><h3>${esc(dg.name)}</h3>
    <ol class="rooms">${dg.order
      .map((n) => {
        const r = dg.rooms[n];
        const cls = n === pl.dungeon.room ? 'here' : pl.dungeon.visited.includes(n) ? 'been' : '';
        return `<li class="${cls}"><b>${esc(n)}</b> — ${esc(r.text)}${r.next.length ? `<small>→ ${esc(r.next.join(' or '))}</small>` : '<small>last room</small>'}</li>`;
      })
      .join('')}</ol>`);
}

// Monarch, day/night, speed, the Ring, energy and other player counters, floating mana.
function statusLine(pid) {
  const s = G.s;
  const pl = s.players[pid];
  const bits = [];
  if (s.monarch === pid) bits.push('<span class="st monarch" title="Draws a card at the beginning of their end step; combat damage to them steals it">♛ Monarch</span>');
  if (pl.cityBlessing) bits.push('<span class="st" title="City\'s blessing">City\'s blessing</span>');
  if (gyLandsOk(pid)) bits.push(`<span class="st gylands" title="${seatNameCap(pid)} may play lands from ${pid === 'p' ? 'your' : 'its'} graveyard (Crucible of Worlds, Ramunap Excavator, Mole Man…). ${pid === 'p' ? 'Double-click a land in the “From graveyard” panel, or right-click it in your graveyard.' : ''}">Lands from graveyard</span>`);
  if (pl.speed) bits.push(`<span class="st" title="Speed">Speed ${pl.speed}${pl.speed >= 4 ? ' (max)' : ''}</span>`);
  {
    const xt = (G.s.extraTurns || {})[pid] || 0;
    if (G.s.active === pid && G.s.inExtraTurn) bits.push('<span class="st xturn now" title="This is an extra turn">⟳ Extra turn</span>');
    if (xt) bits.push(`<span class="st xturn" title="${pid === 'p' ? 'You take' : 'The AI takes'} ${xt} more turn${xt > 1 ? 's' : ''} after this one">⟳ ${xt} extra turn${xt > 1 ? 's' : ''} left</span>`);
  }
  for (const e of pl.emblems || []) bits.push(`<span class="st" title="${esc(e)}">Emblem: ${esc(e.length > 28 ? e.slice(0, 26) + '…' : e)}</span>`);
  if (pl.ring) {
    const rb = pl.ringBearer && card(pl.ringBearer);
    const tip = `The Ring has tempted ${seatName(pid)} ${pl.ringTimes || pl.ring} time(s). Ring-bearer: ${rb && rb.zone === 'battlefield' && rb.controller === pid ? cardName(rb) : 'none'}\n` + RING_TEXT.map((t, k) => `${k < pl.ring ? '✓' : '·'} ${k + 1}. ${t}`).join('\n');
    bits.push(`<span class="st ring" data-ring="${pid}" role="button" title="${esc(tip)}\n(Click for details)">💍 Ring ${pl.ring}/4${rb && rb.zone === 'battlefield' && rb.controller === pid ? ' · ' + esc(cardName(rb).split(',')[0]) : ''}</span>`);
  }
  const names = { energy: 'Energy', experience: 'Experience', rad: 'Rad', ticket: 'Tickets' };
  for (const [k, v] of Object.entries(pl.counters || {})) if (v) bits.push(`<span class="st">${esc(names[k] || k)} ${v}</span>`);
  const pool = (s.pool && s.pool[pid]) || [];
  if (pool.length) {
    const lim = pool.map(poolSym).filter((p) => p.onlyFor);
    const tip = `Floating mana (empties between steps)${lim.length ? ` — ${lim.length} restricted: only for ${[...new Set(lim.map((p) => (/^if:/.test(p.onlyFor) ? p.onlyFor.slice(3).replace(/^(?:to cast|to|on) /, '') : p.onlyFor === 'abilities' ? 'abilities' : p.onlyFor === 'artifactOrAbility' ? 'artifact spells and abilities' : p.onlyFor === 'fromExile' ? 'spells from exile' : p.onlyFor === 'spells' ? 'spells (not abilities)' : p.onlyFor === 'notHand' ? 'abilities and spells not cast from your hand' : p.onlyFor + ' spells')))].join(', ')}` : ''}`;
    // grouped by color with a count: {C}×3 {G}×2 — restricted mana shown separately with a dashed ring
    const groups = new Map();
    for (const x of pool) {
      const p = poolSym(x);
      const key = p.col + '|' + (p.onlyFor || '');
      const g = groups.get(key) || { col: p.col, only: p.onlyFor, n: 0 };
      g.n++;
      groups.set(key, g);
    }
    const order = ['W', 'U', 'B', 'R', 'G', 'C', 'ANY'];
    const pips = [...groups.values()].sort((a, b) => !!a.only - !!b.only || order.indexOf(a.col) - order.indexOf(b.col)).map((g) => {
      const label = g.col === 'ANY' ? '✦' : g.col;
      const only = g.only ? ` — only for ${/^if:/.test(g.only) ? g.only.slice(3).replace(/^(?:to cast|to|on) /, '') : g.only === 'abilities' ? 'abilities' : g.only === 'artifactOrAbility' ? 'artifact spells and abilities' : g.only === 'fromExile' ? 'spells from exile' : g.only === 'spells' ? 'spells (not abilities)' : g.only === 'notHand' ? 'abilities and spells not cast from your hand' : g.only + ' spells'}` : '';
      return `<span class="pool-pip${g.only ? ' only' : ''}" title="${esc(`${g.n} ${g.col === 'ANY' ? 'mana of any color' : '{' + g.col + '}'}${only}`)}"><span class="ms ms-${g.col.toLowerCase()}">${label}</span>${g.n > 1 ? `<i>×${g.n}</i>` : ''}</span>`;
    }).join('');
    bits.push(`<span class="st pool" title="${esc(tip)}"><b>Floating ${pool.length}</b>${pips}</span>`);
  }
  if (pid === 'p' && s.dayNight) bits.push(`<span class="st daynight ${s.dayNight}">${s.dayNight === 'day' ? '☀ Day' : '☾ Night'}</span>`);
  return bits.length ? `<div class="status-row">${bits.join('')}</div>` : '';
}

// compact (pod opponent columns): poison and commander damage rows only once they're above 0
function lifeBlock(pid, compact = false) {
  const pl = G.s.players[pid];
  // Commander damage rows: creature commanders, any commander that's a creature right now (an animated Background), and any row with damage.
  const foes = Object.values(G.s.cards).filter(
    (c) => c.isCommander && c.owner !== pid && (multiplayer() ? true : c.owner === opp(pid)) && (/Creature/.test(DB[c.def].typeLine) || (c.zone === 'battlefield' && isCreature(c)) || pl.cmdDmg[c.iid])
  );
  const cmd = foes
    .filter((c) => !compact || (pl.cmdDmg[c.iid] || 0) > 0)
    .map((c) => {
      const v = pl.cmdDmg[c.iid] || 0;
      return `<div class="cmd-dmg ${v >= 15 ? 'warn' : ''}" title="Commander damage from ${esc(cardName(c))}">
        <span class="lbl">from ${esc(cardName(c).split(',')[0])}</span>
        <button class="mini" data-cmd="${pid}:${c.iid}:-1" aria-label="Less commander damage">−</button>
        <b>${v}</b><small>/21</small>
        <button class="mini" data-cmd="${pid}:${c.iid}:1" aria-label="More commander damage">+</button></div>`;
    })
    .join('');
  return `<div class="life ${pl.life <= 10 ? 'low' : ''}">
      <button class="lbtn" data-life="${pid}:-1" title="−1 (Shift: −5)">−</button>
      <button class="lval" data-setlife="${pid}" title="Click to set life">${pl.life}</button>
      <button class="lbtn" data-life="${pid}:1" title="+1 (Shift: +5)">+</button>
    </div>
    ${dungeonLine(pid)}
    ${statusLine(pid)}
    <div class="subcounters">
      ${compact && !pl.poison ? '' : `<div class="poison" title="Poison counters"><span class="lbl">poison</span>
        <button class="mini" data-poison="${pid}:-1" aria-label="Less poison">−</button><b>${pl.poison}</b><small>/10</small>
        <button class="mini" data-poison="${pid}:1" aria-label="More poison">+</button></div>`}
      ${cmd}
    </div>`;
}

function pile(pid, zone, label) {
  const ids = zoneOf(pid, zone);
  const top = ids.length ? card(ids[ids.length - 1]) : null;
  let face = '';
  if (zone === 'library') face = ids.length ? '<div class="back"></div>' : '';
  else if (top && pid === 'ai' && zone === 'exile' && (top.foretold || top.faceDown)) face = '<div class="card small facedown"></div>'; // foretold cards are hidden
  else if (top) face = cardHTML(top, { small: true });
  return `<div class="pile ${zone}" data-pile="${pid}:${zone}" ${pid === 'p' ? `data-drop="${zone}"` : ''} title="${label} (${ids.length})">
      <div class="pile-face">${face}<b class="pile-n">${ids.length}</b></div>
      <div class="pile-label">${label}</div>
    </div>`;
}

// Cards you can cast from exile (or will be able to): foretold, plotted, on an adventure, impulse draws, suspend…
function exileReady(pid) {
  const s = G.s;
  const items = [];
  for (const c of Object.values(s.cards)) {
    if (c.zone !== 'exile') continue;
    let tag = null;
    let ready = true;
    if (c.owner === pid && c.foretold) { tag = 'Foretold'; ready = c.foretoldTurn < s.turn; }
    else if (c.owner === pid && c.plotted) { tag = 'Plotted'; ready = c.plottedTurn < s.turn; }
    else if (c.owner === pid && c.onAdventure) tag = 'Adventure';
    else if (c.mayPlayFree === pid && (c.mayPlayFreeUntil ?? 1e9) >= s.turn) tag = 'Free';
    else if (c.mayPlay === pid && (c.mayPlayUntil || 0) >= s.turn) tag = c.mayPlayUntil > s.turn + 50 ? (c.myTurnOnly ? 'Your turns' : 'While exiled') : c.mayPlayUntil > s.turn ? 'Until next turn' : 'This turn';
    else if (c.owner === pid && c.warped) tag = 'Warp';
    else if (linkedOk(pid, c)) tag = 'Playable';
    else if (c.owner === pid && c.suspended && c.counters && c.counters.time > 0) { tag = `Suspend ⏳${c.counters.time}`; ready = false; }
    if (!tag) continue;
    // the AI's foretold cards stay face down to you
    const hidden = (pid === 'ai' && c.foretold) || hiddenFromMe(c);
    items.push({ c, tag, ready, hidden });
  }
  if (!items.length) return '';
  const order = { Foretold: 0, Plotted: 1, Adventure: 2, Free: 3, 'This turn': 4, 'Until next turn': 5, Warp: 6 };
  items.sort((a, b) => (order[a.tag] ?? 9) - (order[b.tag] ?? 9));
  return `<div class="exile-ready" title="Cards ${seatName(pid)} can cast from exile">
    <div class="er-title">From exile <b>${items.length}</b></div>
    <div class="er-cards">${items.map(({ c, tag, ready, hidden }) => `<div class="er-item ${ready ? 'ready' : 'waiting'}">${hidden ? '<div class="card small facedown"></div>' : cardHTML(c, { small: true })}<span class="er-tag">${esc(tag)}</span></div>`).join('')}</div>
  </div>`;
}

// Mystic Forge, Future Sight, Courser of Kruphix…: the top card of the library, when its owner may look at it or plays with it revealed
function libraryTop(pid) {
  const a = topAccess(pid);
  if (!(pid === 'p' ? a.look : a.reveal)) return '';
  const top = libTop(pid, 1)[0];
  const c = top && card(top);
  if (!c) return '';
  let tag = 'Top card';
  if (pid === 'p') {
    if (isLand(c) && a.lands) tag = 'Play';
    else if (castOptions('p', c).length) tag = 'Cast';
    else if (zoneAbilities(c).length) tag = 'Plot'; // Fblthp, Lost on the Range
  }
  return `<div class="exile-ready top-ready" title="${pid === 'p' ? 'The top card of your library' : "The top card of the AI's library (revealed)"}${tag === 'Top card' ? '' : ' — double-click to ' + tag.toLowerCase() + ' it'}">
    <div class="er-title">Top of library</div>
    <div class="er-cards"><div class="er-item ${tag === 'Top card' ? 'waiting' : 'ready'}">${cardHTML(c, { small: true })}<span class="er-tag">${tag}</span></div></div>
  </div>`;
}
// Cards in the graveyard that can do something from there: flashback, escape, unearth, Renew, "return this card…",
// and cards with abilities that trigger from the graveyard (Bloodghast, Darklight Phoenix)
const GY_TAG = { handPermit: 'Playable', coram: 'Milled', flashback: 'Flashback', escape: 'Escape', jumpstart: 'Jump-start', retrace: 'Retrace', aftermath: 'Aftermath', disturb: 'Disturb', harmonize: 'Harmonize', mayhem: 'Mayhem', fromGraveyard: 'Cast', impulse: 'This turn', adventure: 'Adventure' };
function graveyardReady(pid) {
  const items = [];
  // Crucible of Worlds, Ramunap Excavator, Mole Man: lands can be played from here (one tile per land name)
  const gyLands = gyLandsOk(pid);
  const landNames = new Set();
  const landDrop = G.s.active === pid && /^main/.test(G.s.step) && !G.s.stack && (G.s.landsPlayed || 0) < landsAllowed(pid);
  for (const c of cardsIn(pid, 'graveyard')) {
    const tags = [];
    let ready = false;
    if (isLand(c) && (gyLands || landsFrom(pid, c))) {
      const nm = DB[c.def].name;
      if (landNames.has(nm)) continue;
      landNames.add(nm);
      tags.push('Play land');
      ready = landDrop;
    }
    try {
      for (const o of castOptions(pid, c)) {
        const t = GY_TAG[o.mode] || 'Cast';
        if (!tags.includes(t)) tags.push(t);
        ready = true;
      }
      const text = oracle(c);
      for (const ab of zoneAbilities(c)) {
        let t;
        if (ab.kind === 'gyAbility') {
          const key = (ab.ab.text || '').slice(0, 24);
          const lm = text.split('\n').find((l) => l.includes(key) && / — /.test(l));
          t = lm ? lm.split(' — ')[0].trim() : /to your hand/i.test(ab.ab.text) ? 'To hand' : /to the battlefield/i.test(ab.ab.text) ? 'Return' : 'Ability';
        } else t = ab.label.split(' ')[0];
        if (!tags.includes(t)) tags.push(t);
        if (ab.kind !== 'dredge') ready = true;
      }
      if (!tags.length && triggersOf({ ...c, controller: c.owner }).some((tr) => tr.fromGy)) tags.push('Returns');
    } catch (e) {
      continue;
    }
    if (!tags.length) continue;
    items.push({ c, tag: tags.slice(0, 2).join(' · '), title: tags.join(', '), ready });
  }
  if (!items.length) return '';
  items.sort((a, b) => b.ready - a.ready);
  return `<div class="exile-ready gy-ready" title="Cards ${seatName(pid)} can use from the graveyard${pid === 'p' ? ' — double-click or right-click one for its options' : ''}">
    <div class="er-title">From graveyard <b>${items.length}</b></div>
    <div class="er-cards">${items.map(({ c, tag, title, ready }) => `<div class="er-item ${ready ? 'ready' : 'waiting'}" title="${esc(title)}${ready ? '' : ' (triggers on its own)'}">${cardHTML(c, { small: true })}<span class="er-tag">${esc(tag)}</span></div>`).join('')}</div>
  </div>`;
}

// your commander just left play: you choose whether it goes to the command zone (shown in the banner, where it can't be missed)
function commanderChoice() {
  const items = Object.values(G.s.cards).filter((c) => c.owner === 'p' && c.isCommander && c.cmdAsk && c.cmdAsk === c.zone);
  if (!items.length) return '';
  const where = { graveyard: 'graveyard', exile: 'exile', hand: 'hand', library: 'library' };
  return items.map((c) => `<div class="combat-bar cmd-ask" data-iid="${c.iid}">
    <div class="cc-row">${cardHTML(c, { small: true })}
      <div class="cc-copy"><span class="eyebrow">Your commander left play</span>
        <h3>${esc(cardName(c))} went to your ${where[c.zone]}</h3>
        <p>Move it to the command zone, or leave it where it is?</p>
        <div class="btns"><button class="primary" data-cmdzone="yes" data-iid="${c.iid}">Command zone</button><button data-cmdzone="no" data-iid="${c.iid}">Leave in ${where[c.zone]}</button></div>
      </div>
    </div></div>`).join('');
}

function commandZone(pid) {
  const ids = zoneOf(pid, 'command');
 const inner = ids.map((i, k) => `<div class="cz-slot" style="--k:${k}">${cardHTML(card(i), { small: true })}</div>`).join('');
  return `<div class="pile cmdtile ${ids.length > 1 ? 'multi' : ''}" data-pile="${pid}:command" ${pid === 'p' ? 'data-drop="command"' : ''} title="Command zone">
    <div class="pile-face">${inner}</div><div class="pile-label">Command</div></div>`;
}

// what to call a seat in the UI: "You", "The AI" (1v1) or "AI 2" (pods)
const seatLabel = (pid) => (pid === 'p' ? 'You' : multiplayer() ? seatName(pid) : 'The AI');
// the player an attack target belongs to (a player, or the controller of a planeswalker/battle)
const targetPlayer = (t) => (isPlayer(t) ? t : card(t) ? (isType(card(t), 'Battle') ? card(t).protector || card(t).controller : card(t).controller) : null);

function handRow(pid) {
  const s = G.s;
  const hand = zoneOf(pid, 'hand');
  const shown = revealAiHand || (aiSlaved() && s.slaved.of === pid) || handControl('p', pid) || (s.handRevealed && s.handRevealed.pid === pid && s.handRevealed.turn === s.turn) || cardsIn('p', 'battlefield').some((c) => c.spiesOn === pid);
  return shown
    ? `<div class="ai-hand-reveal">${hand.map((i) => cardHTML(card(i), { small: true })).join('')}</div>`
    : `<div class="ai-hand" title="${esc(seatLabel(pid))} hand">${hand.map(() => '<i></i>').join('')}<b>${hand.length}</b></div>`;
}

// ------------------------------------------------------------ pods: one column per opponent
// Each opponent's seat (panel + battlefield) lives in the main window's #pod-opps, or in a pop-out window
// (its own, or one shared "all opponents" window). Every grid of seats picks the arrangement that gives the
// biggest cards for its size, and each battlefield starts from a card size that fits the space it has.
const seatEl = (pid) => $(`.seat[data-seat="${pid}"]`);
const seatInWindow = (pid) => { const el = seatEl(pid); return !!el && el.ownerDocument !== document; };
function podGrids() {
  const main = $('#pod-opps');
  return [main, ...popDocs().map((d) => d.querySelector('.pod-grid.pod-win'))].filter(Boolean);
}
// columns x rows for n seats in a W x H box: whichever gives the largest cards
function bestGrid(n, W, H) {
  let best = { c: n, r: 1, score: -1 };
  for (let c = 1; c <= n; c++) {
    const r = Math.ceil(n / c);
    const w = W / c;
    const h = H / r;
    const wide = w / Math.max(1, h) > 2.2; // panel beside the battlefield instead of above it
    const fieldW = wide ? w - 250 : w;
    const fieldH = wide ? h : h - 120;
    const score = Math.min(fieldH / 2.9, (fieldW - 20) / (6 * 0.72)) - (c * r - n) * 4; // empty cells cost a little
    if (score > best.score + 0.5) best = { c, r, score };
  }
  return best;
}
function layoutGrid(grid) {
  const kids = [...grid.querySelectorAll(':scope > .seat')];
  const order = seats();
  const sorted = [...kids].sort((a, b) => order.indexOf(a.dataset.seat) - order.indexOf(b.dataset.seat));
  if (sorted.some((el, k) => el !== kids[k])) sorted.forEach((el) => grid.appendChild(el)); // seating order (only move them if it changed)
  const ph = grid.querySelector(':scope > .pod-ph');
  // players who are out shrink to a one-line bar at the top; the rest share the space
  const live = kids.filter((el) => !el.classList.contains('out'));
  const outs = kids.filter((el) => el.classList.contains('out'));
  const W = grid.clientWidth;
  const H = grid.clientHeight - (ph ? ph.offsetHeight : 0) - outs.length * 34;
  const n = live.length;
  const g = n ? bestGrid(n, W, H) : { c: 1, r: 0 };
  grid.style.gridTemplateColumns = `repeat(${g.c}, minmax(0, 1fr))`;
  grid.style.gridTemplateRows = `${ph ? 'auto ' : ''}${outs.map(() => 'auto ').join('')}repeat(${Math.max(1, g.r)}, minmax(0, 1fr))`;
  for (const el of outs) el.classList.remove('wide');
  for (const el of live) el.classList.toggle('wide', W / g.c / Math.max(1, H / g.r) > 2.2);
}
// the starting card size for a battlefield: three lanes (creatures, other permanents, lands) filling its height
function sizeField(field) {
  const H = field.clientHeight - 16;
  if (H <= 0) return;
  const ch = Math.max(56, Math.min(200, Math.floor(H / 2.9)));
  field.style.setProperty('--ch', `${ch}px`);
  field.style.setProperty('--cw', `${Math.round(ch * 0.716)}px`);
}
// Replace an element's contents only when its markup actually changed. Rebuilding a big board (hundreds of cards,
// each with an image) is the slow part of a click, and most clicks only change one player's area.
function setHTML(el, html) {
  if (el.__html === html && el.firstChild) return false;
  el.innerHTML = html;
  el.__html = html;
  return true;
}
// fit a battlefield's cards to its size, but only when its contents or its size changed since the last fit
function fitField(field, changed, sized) {
  const key = `${field.clientWidth}x${field.clientHeight}`;
  if (!changed && field.__fitKey === key) return;
  field.__fitKey = key;
  if (sized) sizeField(field);
  fitLanes(field);
}

function renderPod() {
  const s = G.s;
  let wrap = $('#pod-opps');
  if (!wrap) {
    // (an older cached index.html may not have the area yet)
    wrap = document.createElement('section');
    wrap.id = 'pod-opps';
    $('#opp-field').after(wrap);
  }
  wrap.hidden = false;
  wrap.classList.add('pod-grid');
  const list = seats().filter(isAI);
  if (wrap.dataset.game !== String(s.seats.join(','))) {
    // a new game: start with every seat in the main window
    wrap.dataset.game = s.seats.join(',');
    for (const [key] of [...popouts]) if (key.startsWith('win:')) popIn(key, false, true);
    wrap.innerHTML = '';
  }
  for (const pid of list) {
    if (seatEl(pid)) continue;
    const sec = document.createElement('section');
    sec.className = `seat seat-${pid}`;
    sec.dataset.seat = pid;
    sec.innerHTML = `<div class="seat-panel panel opp" data-seat-panel="${pid}"></div>
      <div class="seat-field field opp organized" data-seat-field="${pid}" aria-label="${esc(seatName(pid))}'s battlefield"></div>`;
    wrap.appendChild(sec);
  }
  // seats in their own windows leave a tab here
  const away = list.filter(seatInWindow);
  let ph = wrap.querySelector(':scope > .pod-ph');
  if (away.length) {
    if (!ph) { ph = document.createElement('div'); ph.className = 'pod-ph'; wrap.prepend(ph); }
    const html = away.map((pid) => `<span class="pod-away"><span class="dot ${pid}"></span>${esc(seatName(pid))} is in its own window <button class="popout-btn" data-act="popin" data-pid="seat:${pid}" title="Put ${esc(seatName(pid))} back in this window">⇲</button></span>`).join('');
    if (ph.innerHTML !== html) ph.innerHTML = html;
  } else if (ph) ph.remove();
  document.body.classList.toggle('pod-all-away', list.every(seatInWindow));
  const cb = s.combat;
  for (const pid of list) {
    const sec = seatEl(pid);
    const pl = s.players[pid];
    const out = !!pl.lost;
    sec.classList.toggle('active', s.active === pid && !out);
    sec.classList.toggle('out', out);
    const attacked = cb && cb.by && cb.by !== pid ? (cb.attackers || []).filter((a) => targetPlayer((cb.targets || {})[a] || opp(cb.by)) === pid).length : 0;
    sec.classList.toggle('under-attack', !!attacked);
    const inWin = sec.ownerDocument !== document;
    const popBtn = `<button class="popout-btn" data-act="seatmenu" data-pid="${pid}" title="Move ${esc(pl.name)} to its own window, another window, or back${inWin ? ' to the main window' : ''}">${inWin ? '⧉ ▾' : '⧉'}</button>`;
    const head = `<div class="pname"><span class="dot ${pid}"></span>${esc(pl.name)} <small>${esc(s.decks[pid].name)}</small>${s.active === pid && !out ? '<span class="turn-tag">Turn</span>' : ''}${popBtn}</div>`;
    const panel = sec.querySelector('.seat-panel');
    setHTML(panel, out
      ? `${head}<div class="out-note">Out of the game — ${esc(pl.lost)}</div>`
      : `${head}
      <div class="seat-top"><div class="seat-life">${lifeBlock(pid, true)}</div>
        <div class="seat-zones"><div class="piles">${pile(pid, 'library', 'Library')}${pile(pid, 'graveyard', 'Grave')}${pile(pid, 'exile', 'Exile')}${commandZone(pid)}</div>
          <div class="hand-row"><span class="lbl">Hand</span>${handRow(pid)}</div></div></div>
      ${exileReady(pid)}${libraryTop(pid)}${graveyardReady(pid)}
      ${handControl('p', pid) ? `<p class="hint sl-hint">Sen Triplets: double-click ${esc(pl.name)}'s cards to play or cast them with your mana.</p>` : ''}`);
  }
  for (const grid of podGrids()) layoutGrid(grid);
  for (const pid of list) {
    const sec = seatEl(pid);
    const field = sec.querySelector('.seat-field');
    if (s.players[pid].lost) {
      setHTML(field, '<div class="field-hint">Out of the game</div>');
      continue;
    }
    fitField(field, setHTML(field, boardLanes(pid)), true);
  }
}

function renderOpp() {
  const s = G.s;
  if (multiplayer()) return renderPod();
  { const w = $('#pod-opps'); if (w && !w.hidden) { w.hidden = true; w.innerHTML = ''; delete w.dataset.key; delete w.dataset.game; } }
  const hand = zoneOf('ai', 'hand');
  const shown = revealAiHand || aiSlaved() || handControl('p', 'ai') || (s.handRevealed && s.handRevealed.pid === 'ai' && s.handRevealed.turn === s.turn) || cardsIn('p', 'battlefield').some((c) => c.spiesOn === 'ai');
  const backs = shown
    ? `<div class="ai-hand-reveal">${hand.map((i) => cardHTML(card(i), { small: true })).join('')}</div>`
    : `<div class="ai-hand" title="AI hand">${hand.map(() => '<i></i>').join('')}<b>${hand.length}</b></div>`;
  setHTML($('#opp-panel'), `
    <div class="pname"><span class="dot ai"></span>AI <small>${esc(s.decks.ai.name)}</small><button class="popout-btn" data-act="${popouts.has('ai') ? 'popin' : 'popout'}" data-pid="ai" title="${popouts.has('ai') ? 'Put the AI\'s board back in the main window' : 'Pop the AI\'s board out into its own window (for a second screen)'}">${popouts.has('ai') ? '⇲ Bring back' : '⧉ Pop out'}</button></div>
    ${lifeBlock('ai')}
    <div class="piles">${pile('ai', 'library', 'Library')}${pile('ai', 'graveyard', 'Grave')}${pile('ai', 'exile', 'Exile')}${commandZone('ai')}</div>
    ${exileReady('ai')}
    ${libraryTop('ai')}
    ${graveyardReady('ai')}
    <div class="hand-row"><span class="lbl">Hand</span>${backs}</div>
    ${handControl('p', 'ai') ? '<p class="hint sl-hint">Sen Triplets: double-click the AI\'s cards to play or cast them with your mana.</p>' : ''}`);

  // AI battlefield: lanes, mirrored (its creatures face yours)
  const of = $('#opp-field');
  of.classList.add('organized');
  fitField(of, setHTML(of, boardLanes('ai')));
}

// ------------------------------------------------------------ organized battlefield
// Identical permanents stack into one card with a ×N badge; Auras and Equipment tuck behind what they're attached to;
// each lane (creatures / other permanents / lands) shrinks its cards to fit before it wraps.
function stackKey(c) {
  const cb = G.s.combat;
  if (cb && (Object.values(cb.blocks || {}).some((b) => b.includes(c.iid)) || cb.selected === c.iid)) return null;
  // attacking creatures stack with each other (a pile of attacking tokens stays one pile); blocked ones stand alone
  const atk = cb && cb.attackers.includes(c.iid);
  if (atk && (cb.stage !== 'declare' || (cb.blocks && cb.blocks[c.iid]))) return null;
  if (currentPrompt() && currentPrompt().req.candidates.includes(c.iid)) return null;
  if (G.s.stack && G.s.stack.iid === c.iid) return null;
  if (isType(c, 'Planeswalker') || c.isCommander || c.faceDown || c.attachedTo) return null;
  const sick = isCreature(c) && c.sick && !hasKw(c, 'haste') && c.controller === G.s.active;
  return [c.def, c.face || 0, c.tapped ? 1 : 0, c.token ? 1 : 0, sick ? 1 : 0, c.damage || 0, JSON.stringify(c.counters || {}), JSON.stringify(c.grants || []), JSON.stringify(c.eot || null),
    JSON.stringify(c.eotGrants || []), JSON.stringify(c.auraBuffs || {}), c.chosenType || '', c.chosenMode || '', c.chosenColor || '', c.chosenCardType || '', c.chosenName || '', JSON.stringify(c.unlocked || null), c.prepared ? 1 : 0, c.pacifiedBy || '', c.notLegendary ? 1 : 0, c.sector || '', c.floated ? 1 : 0, atk ? 'A' : ''].join('|');
}
// the other cards in the same board pile as c (same stackKey, nothing attached to them)
function pileMates(c) {
  const k = stackKey(c);
  if (!k) return [c];
  const hosts = new Set(seats().flatMap((p) => cardsIn(p, 'battlefield')).filter((a) => a.attachedTo && !isCreature(a)).map((a) => a.attachedTo));
  if (hosts.has(c.iid)) return [c];
  return cardsIn(c.controller, 'battlefield').filter((x) => !hosts.has(x.iid) && stackKey(x) === k);
}
// declare attackers on a pile: how many of them go (or come back)
async function pileAttack(c, all) {
  const cb = G.s.combat;
  const pile = pileMates(c);
  const attacking = cb.attackers.includes(c.iid);
  if (pile.length < 2) return toggleAttacker(c.iid);
  const n = all ? pile.length : await askPileCount(c, pile.length, attacking);
  if (!n) return;
  for (const x of pile.slice(0, n)) if (cb.attackers.includes(x.iid) === attacking) toggleAttacker(x.iid);
  render();
}
function askPileCount(c, max, removing) {
  return new Promise((resolve) => {
    const nm = esc(cardName(c));
    const dlg = openDialog(`<form class="numform"><span class="eyebrow">${removing ? 'Remove from attack' : 'Declare attackers'}</span>
      <h3>${removing ? `Pull back how many ${nm}?` : `Attack with how many ${nm}?`}</h3>
      <div class="btns pile-quick"><button type="button" data-n="1">1</button>${max > 3 ? `<button type="button" data-n="${Math.ceil(max / 2)}">Half (${Math.ceil(max / 2)})</button>` : ''}<button type="button" class="primary" data-n="${max}">All ${max}</button></div>
      <input id="num-input" type="number" value="${max}" min="1" max="${max}" step="1">
      <div class="btns"><button type="submit">OK</button><button type="button" data-close>Cancel</button></div>
      <p class="hint">Shift-click a pile to send the whole pile without this prompt.</p></form>`, { small: true, onClose: () => resolve(0) });
    const done = (v) => { closeDialog(true); resolve(Math.max(0, Math.min(max, v || 0))); };
    dlg.addEventListener('click', (e) => { const b = e.target.closest('button[data-n]'); if (b) done(+b.dataset.n); });
    const input = $('#num-input', dlg);
    $('form', dlg).addEventListener('submit', (e) => { e.preventDefault(); done(parseInt(input.value, 10)); });
  });
}

const ROCK_MEMO = new Map();
function boardLanes(pid) {
  const bf = cardsIn(pid, 'battlefield');
  const onField = new Set(bf.map((c) => c.iid));
  const all = seats().flatMap((k) => cardsIn(k, 'battlefield'));
  // attachments live with their host (even an Aura you put on the opponent's creature)
  const att = {};
  for (const a of all) if (a.attachedTo && card(a.attachedTo) && card(a.attachedTo).zone === 'battlefield' && !isCreature(a)) (att[a.attachedTo] = att[a.attachedTo] || []).push(a);
  const tucked = new Set(Object.values(att).flat().map((a) => a.iid));
  const free = bf.filter((c) => !tucked.has(c.iid));
  const nm = (c) => cardName(c);
  const byName = (a, b) => nm(a).localeCompare(nm(b)) || (a.tapped ? 1 : 0) - (b.tapped ? 1 : 0);
  // mana rocks (noncreature, nonland permanents that make mana) live next to the lands
  const isRock = (c) => {
    if (isCreature(c) || isLand(c) || isType(c, 'Planeswalker')) return false;
    // only decides which lane it's drawn in, so remember the answer per card name/state (working out mana abilities is slow)
    const k = `${c.def}|${c.face || 0}|${c.controller}|${c.lostAbilities ? 1 : 0}|${(c.layerFx || []).length}|${c.attachedTo || ''}`;
    if (!ROCK_MEMO.has(k)) { if (ROCK_MEMO.size > 4000) ROCK_MEMO.clear(); ROCK_MEMO.set(k, !!manaAbility({ ...c, tapped: false, sick: false })); }
    return ROCK_MEMO.get(k);
  };
  const creatures = free.filter((c) => isCreature(c));
  const lands = free.filter((c) => isLand(c) && !isCreature(c));
  const rocks = free.filter(isRock);
  const other = free.filter((c) => !creatures.includes(c) && !lands.includes(c) && !rocks.includes(c));
  // creatures: commanders, then cards, then tokens; others: planeswalkers, enchantments, artifacts, the rest
  const cSort = (c) => (c.isCommander ? 0 : c.token ? 2 : 1);
  creatures.sort((a, b) => cSort(a) - cSort(b) || byName(a, b));
  const oSort = (c) => (isType(c, 'Planeswalker') ? 0 : isType(c, 'Battle') ? 1 : isType(c, 'Enchantment') ? 2 : isType(c, 'Artifact') ? 3 : 4);
  other.sort((a, b) => oSort(a) - oSort(b) || byName(a, b));
  // lands: basics by type first, then the rest by name
  const BASIC = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes'];
  const lSort = (c) => { const k = BASIC.indexOf(nm(c)); return k >= 0 ? k : 10; };
  lands.sort((a, b) => lSort(a) - lSort(b) || byName(a, b));
  rocks.sort(byName);
  const lane = (arr, cls, empty, groupOf) => {
    const groups = [];
    const byKey = {};
    for (const c of arr) {
      const k = att[c.iid] ? null : stackKey(c);
      if (k && byKey[k]) byKey[k].n++;
      else {
        const g = { c, n: 1 };
        if (k) byKey[k] = g;
        groups.push(g);
      }
    }
    let lastGroup = null;
    const html = groups.map(({ c, n }) => {
      const g = groupOf ? groupOf(c) : null;
      const sep = lastGroup !== null && g !== lastGroup ? '<span class="lane-sep"></span>' : '';
      lastGroup = g;
      const host = sep + cardHTML(c, { count: n, stacked: n > 1 });
      const a = (att[c.iid] || []).filter((x) => !onField.has(x.iid) || true);
      if (!a.length) return host;
      return `${sep}<div class="host" style="--att:${a.length}">${a.map((x, k) => `<div class="att" style="--k:${k}">${cardHTML(x)}</div>`).join('')}${host.slice(sep.length)}</div>`;
    }).join('');
    return `<div class="lane ${cls}">${html || (empty ? `<span class="row-empty">${empty}</span>` : '')}</div>`;
  };
  const lanes = [
    lane(creatures, 'creatures', pid === 'ai' ? 'No creatures' : '', (c) => (c.token ? 't' : 'c')),
    lane(other, 'others', '', oSort),
    lane([...lands, ...rocks], 'lands', '', (c) => (rocks.includes(c) ? 'rock' : 'land')),
  ];
  return pid === 'ai' ? lanes.reverse().join('') : lanes.join('');
}

// shrink a lane's cards until they fit on one line (down to 60%), then let it wrap; then make the whole board fit
// the height. Sizes are worked out arithmetically from the lane contents, so the browser only lays out once.
function fitLanes(root) {
  const cs = getComputedStyle(root);
  const bw = parseFloat(cs.getPropertyValue('--cw')) || 80;
  const bh = parseFloat(cs.getPropertyValue('--ch')) || 112;
  const W = root.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
  const H = root.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
  const lanes = [...root.querySelectorAll('.lane')].map((ln) => {
    const items = [...ln.children].filter((x) => !x.classList.contains('lane-sep') && !x.classList.contains('row-empty'));
    let tapped = 0;
    let stacked = 0;
    let att = 0;
    for (const it of items) {
      const cardEl = it.classList.contains('host') ? it.lastElementChild : it;
      if (cardEl && cardEl.classList.contains('tapped')) tapped++;
      if (cardEl && cardEl.classList.contains('stacked')) stacked++;
      if (it.classList.contains('host')) att = Math.max(att, +(it.style.getPropertyValue('--att') || 0));
    }
    const seps = ln.querySelectorAll(':scope > .lane-sep').length;
    const base = ln.classList.contains('lands') ? 0.78 : ln.classList.contains('others') ? 0.9 : 1;
    return { ln, n: items.length, tapped, stacked, att, seps, base };
  });
  const widthAt = (L, w, h) => L.n * w + L.tapped * (h - w) + L.stacked * 6 + Math.max(0, L.n - 1) * 8 + L.seps * 13;
  const layout = (g) => {
    let total = 0;
    for (const L of lanes) {
      if (!L.n) {
        L.h = 0;
        continue;
      }
      let sc = L.base;
      const need = widthAt(L, bw * g * sc, bh * g * sc);
      if (need > W) sc = Math.max(0.6, sc * (W / need));
      const w = bw * g * sc;
      const h = bh * g * sc;
      const rows = Math.max(1, Math.ceil(widthAt(L, w, h) / Math.max(1, W)));
      L.sc = sc;
      L.rows = rows;
      L.h = rows * (h + 6) + L.att * 18 + (rows - 1) * 10;
      total += L.h + 10;
    }
    return total;
  };
  let g = 1;
  let total = layout(g);
  for (let k = 0; k < 8 && total > H && g > 0.55; k++) {
    g = Math.max(0.55, g * Math.max(0.8, Math.min(0.97, H / total)));
    total = layout(g);
  }
  for (const L of lanes) {
    if (!L.n) continue;
    L.ln.style.setProperty('--cw', `${Math.round(bw * g * L.sc)}px`);
    L.ln.style.setProperty('--ch', `${Math.round(bh * g * L.sc)}px`);
    L.ln.classList.toggle('wrap', L.rows > 1);
  }
}

function renderMine() {
  const s = G.s;
  const field = $('#my-field');
  window.__fieldWidth = field.clientWidth;
  window.__fieldHeight = field.clientHeight;
  const bf = cardsIn('p', 'battlefield');
  const organized = G.settings.boardLayout !== 'free';
  field.classList.toggle('organized', organized);
  if (organized) {
    fitField(field, setHTML(field, bf.length ? boardLanes('p') : '<div class="field-hint">Drag cards here from your hand, or double-click them.</div>'));
  } else {
    field.__html = null; // free layout: always rebuilt (cards are moved by hand)
    for (const c of bf) if (c.x === null || c.x === undefined) Object.assign(c, freeSpotFor(c));
    field.innerHTML = bf.map((c) => cardHTML(c, { abs: true })).join('') +
      (bf.length ? '' : '<div class="field-hint">Drag cards here from your hand, or double-click them.</div>');
  }
  const tb = $('#btn-tidy');
  if (tb) tb.hidden = organized;
  setHTML($('#my-panel'), `
    <div class="pname"><span class="dot you"></span>You <small>${esc(s.decks.p.name)}</small></div>
    ${lifeBlock('p')}
    <div class="piles">${pile('p', 'library', 'Library')}${pile('p', 'graveyard', 'Grave')}${pile('p', 'exile', 'Exile')}${commandZone('p')}</div>
    ${libraryTop('p')}
    ${exileReady('p')}
    ${graveyardReady('p')}`);
}

function freeSpotFor(c) {
  return freeSpot(c);
}

function renderHand() {
  const hand = cardsIn('p', 'hand');
  setHTML($('#hand'), hand.map((c) => cardHTML(c)).join('') ||
    '<div class="field-hint">Your hand is empty.</div>');
  $('#hand-count').textContent = hand.length;
}

// where you've dragged the prompts to ({x, y} in the window), or null for their usual place
let bannerPos = (() => {
  try {
    const v = JSON.parse(localStorage.getItem('edhpt:bannerPos'));
    return v && Number.isFinite(v.x) && Number.isFinite(v.y) ? v : null;
  } catch (e) {
    return null;
  }
})();
function saveBannerPos() {
  try {
    if (bannerPos) localStorage.setItem('edhpt:bannerPos', JSON.stringify(bannerPos));
    else localStorage.removeItem('edhpt:bannerPos');
  } catch (e) { /* private mode: it just won't be remembered */ }
}
function placeBanner(el) {
  el.classList.toggle('floating', !!bannerPos);
  if (!bannerPos) {
    el.style.left = el.style.top = '';
    return;
  }
  // keep at least the grip inside the window
  const w = el.offsetWidth || 300;
  const x = Math.min(Math.max(0, bannerPos.x), window.innerWidth - Math.min(w, 120));
  const y = Math.min(Math.max(0, bannerPos.y), window.innerHeight - 40);
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
}
function bindBannerDrag() {
  document.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest && e.target.closest('#banner .banner-grip');
    if (!grip || e.button !== 0) return;
    e.preventDefault();
    const el = document.getElementById('banner');
    const r = el.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    document.body.classList.add('banner-dragging');
    const moveTo = (ev) => {
      bannerPos = { x: Math.round(ev.clientX - dx), y: Math.round(ev.clientY - dy) };
      placeBanner(el);
    };
    const up = () => {
      document.removeEventListener('pointermove', moveTo);
      document.removeEventListener('pointerup', up);
      document.body.classList.remove('banner-dragging');
      saveBannerPos();
      const g = el.querySelector('.banner-grip');
      if (g && bannerPos) g.textContent = 'Double-click to put back';
    };
    document.addEventListener('pointermove', moveTo);
    document.addEventListener('pointerup', up);
  });
  document.addEventListener('dblclick', (e) => {
    if (!(e.target.closest && e.target.closest('#banner .banner-grip'))) return;
    bannerPos = null;
    saveBannerPos();
    const el = document.getElementById('banner');
    placeBanner(el);
    const g = el.querySelector('.banner-grip');
    if (g) g.textContent = 'Drag to move';
  });
  window.addEventListener('resize', () => placeBanner(document.getElementById('banner')));
}
bindBannerDrag();

// the end-of-game report (report.js); also in the game menu while a game is going
export function openReport() {
  if (!G.s) return;
  const dlg = openDialog(reportHtml(G.s), { wide: true });
  wireChart(dlg);
  $('.gr-copy', dlg).addEventListener('click', async (e) => {
    try { await navigator.clipboard.writeText(reportText(G.s)); e.target.textContent = 'Copied'; } catch (err) { e.target.textContent = "Couldn't copy"; }
  });
}
function renderBanner() {
  const s = G.s;
  const el = $('#banner');
  let html = '';
  if (recordResult(s) && s.winner) setTimeout(async () => { await knockoutDone(); if (G.s === s && !$('#dialog .dlg')) openReport(); }, 1600);
  const over = s.winner && !s.continueAfterWin;
  if (over && multiplayer()) {
    // pods: you win, you're out (the AIs can play on), or an AI won the table
    const left = livingSeats();
    const youOut = !!s.players.p.lost;
    const head = s.winner === 'draw' ? 'The game is a draw' : s.winner === 'p' ? 'You win' : youOut && left.length > 1 ? "You're out" : `${seatName(s.winner)} wins`;
    const why = youOut ? s.players.p.lost : s.lastLoss || '';
    html = `<div class="combat-bar ${s.winner === 'p' ? 'win' : 'danger'}"><span class="eyebrow">${youOut && left.length > 1 ? `${left.length} players left` : 'Game over'}</span>
      <h3>${esc(head)}</h3><p>${esc(why)}</p>
      <div class="btns"><button class="primary" data-act="rematch">Rematch</button>${youOut && left.length > 1 ? '<button data-act="watch">Watch the rest</button>' : ''}<button data-act="report">Game report</button><button data-act="newdecks">Change decks</button></div></div>`;
  } else if (over) {
    html = `<div class="combat-bar ${s.winner === 'p' ? 'win' : 'danger'}"><span class="eyebrow">Game over</span>
      <h3>${s.winner === 'p' ? 'You win' : 'The AI wins'}</h3><p>${esc(s.players[opp(s.winner)].lost || '')}</p>
      <div class="btns"><button class="primary" data-act="rematch">Rematch</button><button data-act="continue">Keep playing</button><button data-act="report">Game report</button><button data-act="newdecks">Change decks</button></div></div>`;
  } else if (currentPrompt()) {
    const r = currentPrompt().req;
    const srcName = r.src ? cardName(card(r.src.iid) || r.src) : '';
    html = `<div class="combat-bar targeting"><span class="eyebrow">${esc(srcName)}</span>
      <p>${esc(r.prompt)}. ${r.candidates.length ? 'Legal targets are highlighted — click one.' : ''}</p>
      <div class="btns">
        ${(r.players || []).map((pid) => `<button class="${isAI(pid) ? 'primary' : ''}" data-tgt-player="${pid}">${isAI(pid) ? (multiplayer() ? `Target ${esc(seatName(pid))}` : 'Target the AI') : 'Target yourself'}</button>`).join('')}
        ${r.optional ? '<button data-act="tgt-skip">No target</button>' : ''}
        ${r.forced ? '' : '<button data-act="tgt-cancel">Cancel <kbd>Esc</kbd></button>'}
      </div></div>`;
  } else if (s.pstack && onStack(s.pstack)) {
    html = `<div class="thinking"><span class="spinner"></span>Resolving ${s.pstack.copyFace ? 'a copy of ' : ''}${esc(cardName({ ...onStack(s.pstack), face: s.pstack.copyFace || onStack(s.pstack).face }))}…</div>`;
  } else if (s.stack && onStack(s.stack)) {
    // a prepared creature's spell copy shows as that spell
    const c = s.stack.copyFace ? { ...onStack(s.stack), face: s.stack.copyFace, zone: 'hand' } : onStack(s.stack);
    const arena = G.settings.arenaMode;
    const responses = arena ? cardsIn('p', 'hand').concat(cardsIn('p', 'command')).filter(respondable).length : 0;
    html = `<div class="stack">
      <div class="stack-card">${cardHTML(c)}</div>
      <div class="stack-copy"><span class="eyebrow">${(() => { const w = multiplayer() && isAI(s.stack.by) ? seatName(s.stack.by) : 'AI'; return s.stack.trigger ? `${w}'s ability triggers` : s.stack.ability ? `${w} is activating an ability` : s.stack.copyFace ? `${w} is casting a copy of` : `${w} is casting`; })()}</span><h3>${esc(cardName(c))}</h3>
      <p>${esc(s.stack.ability || oracle(c)).replace(/~/g, esc(cardName(c))).replace(/\n/g, '<br>')}</p>
      ${(s.stack.targets || []).length ? `<p class="stack-targets">🎯 Targeting: ${targetWords(s.stack.targets).map((w) => `<b>${esc(w)}</b>`).join(', ')} <small>(highlighted in red)</small></p>` : ''}
      ${arena ? `<p class="hint">${responses ? `You have ${responses} instant-speed card${responses > 1 ? 's' : ''} you can afford (glowing in your hand) — double-click one to respond, or let it resolve.` : 'You have nothing you can cast in response.'}</p>` : ''}
      <div class="btns"><button class="primary" data-act="resolve">Let it resolve <kbd>Enter</kbd></button>
      ${arena ? '' : '<button data-act="counter" title="Tabletop mode: counter it by hand">Counter it</button>'}</div></div></div>`;
  } else if (pendingCombat && /^ai(?:BeginCombat|EndStep)$/.test(pendingCombat.kind)) {
    const k = pendingCombat.kind;
    const who = seatName(pendingCombat.pid || s.active);
    const head = k === 'aiEndStep' ? `End of ${who === 'the AI' ? "the AI's" : who + "'s"} turn` : `${who === 'the AI' ? 'The AI' : who} is about to attack`;
    const what = k === 'aiEndStep'
      ? 'You have something you can do at instant speed: cast an instant or flash card, or activate an ability, before the turn ends.'
      : 'Beginning of combat: you can cast instants or activate abilities before attackers are declared (tap a would-be attacker, flash in a blocker).';
    html = `<div class="combat-bar"><span class="eyebrow">Your priority</span><p><b>${esc(head)}.</b> ${what}</p>
      <div class="btns"><button class="primary" data-act="combat-go">${k === 'aiEndStep' ? 'Pass — end the turn' : 'Pass — go to attacks'} <kbd>Enter</kbd></button></div></div>`;
  } else if (pendingCombat && s.combat) {
    const k = pendingCombat.kind;
    const head = k === 'afterBlocks' ? 'Blockers declared' : k === 'aiAttack' ? `${multiplayer() && s.combat && isAI(s.combat.by) ? seatName(s.combat.by) : 'The AI'} attacks${multiplayer() ? '' : ' you'}` : 'Attackers declared';
    const what = k === 'afterBlocks'
      ? 'Before damage: cast instants or activate abilities now. If you sacrifice a blocker, the attacker it blocked stays blocked (no damage to you unless it has trample).'
      : k === 'aiAttack'
        ? "You can't block, but you can respond: cast instants or activate abilities before damage."
        : `Attack triggers have resolved. Before ${multiplayer() ? 'the defending players block' : 'the AI blocks'}, you can cast instants or activate abilities.`;
    html = `<div class="combat-bar ${k === 'beforeBlocks' ? '' : 'danger'}"><span class="eyebrow">${head}</span>
      <p>${what}</p>
      <div class="btns"><button class="primary" data-act="combat-go">${k === 'beforeBlocks' ? 'Continue to blocks' : 'Deal damage'} <kbd>Enter</kbd></button></div></div>`;
  } else if (s.combat && s.combat.by === 'p') {
    const cb = s.combat;
    if (cb.stage === 'declare') {
      const pw = cb.attackers.reduce((a, i) => a + Math.max(0, power(card(i))), 0);
      const perTax = Math.max(0, ...opponents('p').map((o) => cardsIn(o, 'battlefield').map(attackTaxOf).filter(Boolean).reduce((a, t) => a + t.per, 0)));
      const taxNow = cb.attackers.length ? attackTax(cb.attackers, cb.targets || {}, 'p') : 0;
      const taxLine = perTax ? ` <span class="taxline">Attack tax: {${perTax}} per attacker${taxNow ? ` — <b>{${taxNow}}</b> for these` : ''}.</span>` : '';
      html = `<div class="combat-bar"><span class="eyebrow">Declare attackers</span>
        <p>Click your untapped creatures to attack${multiplayer() ? ' (you choose which player each one attacks next)' : ' the AI'}. ${cb.attackers.length ? `<b>${cb.attackers.length}</b> attacking for <b>${pw}</b>.` : ''}${taxLine}</p>
        <div class="btns"><button class="primary" data-act="attack" ${cb.attackers.length ? '' : 'disabled'}>Attack</button>
        <button data-act="all-attack">Select all</button><button data-act="skip-combat">Skip combat</button></div>
        ${multiplayer() ? `<div class="btns all-at"><span class="all-at-lbl">All attack:</span>${opponents('p').filter((o) => !G.s.players[o].lost).map((o) => `<button data-act="all-at" data-pid="${o}" title="Every creature that can attack goes at ${esc(seatName(o))}">${esc(seatName(o))}</button>`).join('')}</div>` : ''}</div>`;
    } else if (cb.stage === 'damage') {
      const bl = Object.keys(cb.blocks).length, ninjas = strikers().slice(0, 6);
      html = `<div class="combat-bar"><span class="eyebrow">Blocks declared</span>
        <p>${bl ? `${multiplayer() ? 'They' : 'The AI'} blocked ${bl} attacker${bl > 1 ? 's' : ''}. Numbered tags show who blocks whom.` : multiplayer() ? 'No one blocked.' : 'The AI did not block.'} Use tricks now by hand, then deal damage.${ninjas.length ? ' Or swap an unblocked attacker for one of these:' : ''}</p>
        <div class="btns">${ninjas.map(({ c, w, k }) => `<button data-act="strike" data-iid="${c.iid}" data-k="${k}">${esc(cardName(c))}: ${manaSymbols(w.label)}</button>`).join('')}<button class="primary" data-act="damage">Deal damage <kbd>Enter</kbd></button></div></div>`;
    }
  } else if (s.combat && isAI(s.combat.by) && pendingBlocks) {
    const cb = s.combat;
    // pods: only the creatures attacking you (or your planeswalkers and battles) count, and only those can be blocked
    const atMe = (a) => !multiplayer() || targetPlayer((cb.targets || {})[a] || 'p') === 'p';
    const total = cb.attackers.filter((a) => atMe(a) && !(cb.blocks[a] || []).length).reduce((a, i) => a + Math.max(0, power(card(i))), 0);
    html = `<div class="combat-bar danger"><span class="eyebrow">${multiplayer() ? `${esc(seatName(cb.by))} attacks you` : 'The AI attacks you'}</span>
      <p>${cb.selected ? `Now click the attacker that <b>${esc(cardName(card(cb.selected)))}</b> should block.` : 'Click one of your untapped creatures, then the attacker it blocks. Click a blocker again to remove it.'}
      Unblocked damage: <b>${total}</b>${total >= G.s.players.p.life ? ' — <b class="lethal">lethal</b>' : ''}. You can also cast instants or activate abilities before you block.</p>
      <div class="btns"><button class="primary" data-act="blocks">${Object.values(cb.blocks).some((b) => b.length) ? 'Confirm blocks' : 'No blocks'} <kbd>Enter</kbd></button></div></div>`;
  } else if (pendingRespond) {
    // the AI is waiting on you but nothing is showing on the stack (it already resolved or left): never leave the game stuck
    html = `<div class="combat-bar"><span class="eyebrow">Your priority</span><p>The AI is waiting for you to pass priority.</p>
      <div class="btns"><button class="primary" data-act="resolve">Continue <kbd>Enter</kbd></button></div></div>`;
  } else if (run.aiBusy) {
    // pods: an AI attacking other players — say who it's going after
    const cb = s.combat;
    let fight = '';
    if (multiplayer() && cb && isAI(cb.by) && (cb.attackers || []).length) {
      const per = new Map();
      for (const a of cb.attackers) {
        const tp = targetPlayer((cb.targets || {})[a] || opp(cb.by));
        if (tp) per.set(tp, (per.get(tp) || 0) + 1);
      }
      fight = [...per.entries()].map(([k, n]) => `${k === 'p' ? 'you' : esc(seatName(k))} (${n} creature${n > 1 ? 's' : ''})`).join(' and ');
    }
    html = fight
      ? `<div class="thinking attacking"><span class="spinner"></span>${esc(seatName(cb.by))} is attacking ${fight}…</div>`
      : `<div class="thinking"><span class="spinner"></span>${s.active === 'p' ? `${multiplayer() ? 'The AIs are' : 'AI is'} deciding whether to respond…` : multiplayer() ? `${esc(seatName(s.active))} is taking its turn…` : 'AI is taking its turn…'}</div>`;
  }
  // a commander choice goes on top of whatever else is showing (except game over or picking a target)
  if (!over && !currentPrompt()) html = commanderChoice() + html;
  // a grip on top lets you drag the prompt anywhere (double-click it to put it back)
  if (html) html = `<div class="banner-grip" title="Drag to move these prompts anywhere. Double-click to put them back.">${bannerPos ? 'Double-click to put back' : 'Drag to move'}</div>` + html;
  el.innerHTML = html;
  el.hidden = !html;
  const on = !!html;
  // wide screens dock it in the right column (style.css), narrow screens float it over the table, unless you've moved it
  el.style.top = '';
  placeBanner(el);
  const padChanged = false;
  if (document.body.classList.contains('banner-on') !== on || padChanged) {
    document.body.classList.toggle('banner-on', on);
    for (const f of [$('#opp-field'), $('#my-field'), ...$$('.seat-field')]) if (f && f.classList.contains('organized')) fitLanes(f);
  }
}

function renderLog() {
  const el = $('#log');
  el.innerHTML = G.s.log
    .map((l) => (l.who === 'turn' ? `<li class="turn">${esc(l.html)}</li>` : `<li class="${l.who}">${l.html}</li>`))
    .join('');
  if (!logScrolledUp) el.scrollTop = el.scrollHeight;
}

let previewDef = null;
let previewFace = 0;
let previewIid = null;
function renderPreview() {
  const el = $('#preview');
  let c = previewIid ? card(previewIid) : null;
  if (previewIid && !c) previewIid = null;
  const d = c ? DB[c.def] : previewDef ? DB[previewDef] : null;
  if (!d || (c && c.faceDown && !isMine(c)) || hiddenFromMe(c)) {
    el.innerHTML = '<div class="pv-empty">Hover a card to see it here.</div>';
    return;
  }
  const fi = c ? c.face || 0 : previewFace;
  const f = d.faces[fi] || d.faces[0];
  const src = f.imgLarge || f.img;
  const extras = [];
  if (c && c.zone === 'battlefield' && isCreature(c)) {
    extras.push(`<span>P/T <b>${power(c)}/${toughness(c)}</b>${c.damage ? ` · ${c.damage} damage` : ''}</span>`);
  }
  if (c && c.attachedTo && card(c.attachedTo)) extras.push(`<span>Attached to ${esc(cardName(card(c.attachedTo)))}</span>`);
  el.innerHTML = `${src ? `<img src="${src}" alt="${esc(f.name)}" onerror="cardImgError(this)">` : ''}
    <div class="pv-text">
      <div class="pv-head"><b>${esc(f.name)}</b><span>${manaSymbols(f.manaCost)}</span></div>
      <div class="pv-type">${esc(f.typeLine)}</div>
      <p>${esc(f.oracle).replace(/\n/g, '<br>')}</p>
      ${f.power !== undefined && f.power !== null && f.power !== '' && f.toughness !== undefined ? `<div class="pv-pt">${esc(f.power)}/${esc(f.toughness)}</div>` : ''}
      ${f.loyalty ? `<div class="pv-pt">Loyalty ${esc(f.loyalty)}</div>` : ''}
      ${extras.length ? `<div class="pv-extra">${extras.join('')}</div>` : ''}
      ${d.faces.length > 1 ? `<div class="pv-faces">${d.faces.map((x, k) => `<span class="${k === fi ? 'on' : ''}">${esc(x.name)}</span>`).join(' // ')}</div>` : ''}
    </div>`;
}

function setPreview(iid, defId, faceIdx = 0) {
  if (iid === previewIid && defId === previewDef) return;
  previewIid = iid;
  previewDef = defId;
  previewFace = faceIdx;
  renderPreview();
}

// ------------------------------------------------------------ hooks for the game loop
hooks.render = render;
hooks.wait = (ms) => new Promise((r) => setTimeout(r, ms)).then(knockoutDone);
hooks.respond = (iid) => {
  setPreview(iid, null);
  if (!G.settings.pauseOnAiSpells) return new Promise((r) => setTimeout(() => r('resolve'), Math.max(500, G.settings.aiSpeed)));
  return new Promise((r) => {
    pendingRespond = r;
    pendingRespondIid = iid;
    render(); // light up the cards you can respond with
  });
};
// Combat windows where you get priority: after attack triggers (before blocks), and after blocks (before damage).
// Only when you could actually do something: an instant or flash card you can afford, or an ability you can activate.
let pendingCombat = null;
function canActInCombat() {
  if (canRespondNow() && G.settings.arenaMode) return true;
  if (!G.settings.arenaMode) return true; // tabletop mode: always give the window
  return cardsIn('p', 'battlefield').some((c) => activatedAbilities(c).some((ab) => {
    if (ab.kind !== 'ability' || ab.sorcery) return false;
    if (/^Add\b/.test(ab.text || '')) return false;
    if (ab.tap && (c.tapped || (tapSick(c)))) return false;
    return !ab.mana || !!payCost(ab.mana.replace(/\{X\}/g, ''), manaSources('p', { ability: true }).filter((m) => m.iid !== c.iid || !ab.tap));
  }));
}
// Your priority in an opponent's beginning of combat and end step. It only stops when you could actually do something
// (in either mode): an instant or flash card you can afford, or an ability you can activate. Turn it off in settings.
function hasInstantSpeedPlay() {
  if (cardsIn('p', 'hand').concat(cardsIn('p', 'command')).some((c) => castOptions('p', c).some((o) => timingOk('p', c, o) && affordable(c, o)))) return true;
  return cardsIn('p', 'battlefield').some((c) => activatedAbilities(c).some((ab) => {
    if (ab.kind !== 'ability' || ab.sorcery) return false;
    if (/^Add\b/.test(ab.text || '')) return false;
    if (ab.tap && (c.tapped || (tapSick(c)))) return false;
    return !ab.mana || !!payCost(ab.mana.replace(/\{X\}/g, ''), manaSources('p', { ability: true }).filter((m) => m.iid !== c.iid || !ab.tap));
  }));
}
hooks.priorityWindow = (kind, pid) => {
  if (aiSlaved() || G.settings.stopOnPriority === false || G.s.players.p.lost || !hasInstantSpeedPlay()) return Promise.resolve();
  return new Promise((r) => {
    pendingCombat = { kind, resolve: r, pid };
    render();
  });
};
hooks.combatWindow = (kind) => {
  if (aiSlaved() || !canActInCombat()) return Promise.resolve();
  return new Promise((r) => {
    pendingCombat = { kind, resolve: r };
    render();
  });
};
function endCombatWindow() {
  const p = pendingCombat;
  pendingCombat = null;
  if (p) p.resolve();
  render();
}
hooks.askBlocks = () =>
  new Promise((r) => {
    pendingBlocks = r;
    render();
  });
// Several blockers (or trample): you divide the attacker's combat damage. Any division among the blockers is allowed;
// damage can go past them to the player only with trample, once every blocker has been assigned lethal damage.
hooks.assignDamage = (a, blockers, dmg, trample, deathtouch) =>
  new Promise((resolve) => {
    const lethal = (b) => (deathtouch ? 1 : Math.max(0, toughness(b) - (b.damage || 0)));
    const dflt = () => {
      const m = {};
      let left = dmg;
      for (const b of blockers) {
        const g = Math.min(left, lethal(b));
        m[b.iid] = g;
        left -= g;
      }
      if (left > 0) {
        if (trample) m.player = left;
        else m[blockers[0].iid] += left;
      }
      if (trample && m.player === undefined) m.player = 0;
      return m;
    };
    let plan = dflt();
    const rows = () => blockers.map((b) => `<div class="as-row" data-k="${b.iid}"><span class="as-name">${esc(cardName(b))} <small>${power(b)}/${toughness(b) - (b.damage || 0)} · lethal ${lethal(b)}</small></span>
        <button data-d="-1" data-k="${b.iid}">−</button><b class="as-n">${plan[b.iid] || 0}</b><button data-d="1" data-k="${b.iid}">+</button></div>`).join('')
      + (trample ? `<div class="as-row" data-k="player"><span class="as-name">The AI <small>(trample)</small></span><button data-d="-1" data-k="player">−</button><b class="as-n">${plan.player || 0}</b><button data-d="1" data-k="player">+</button></div>` : '');
    const used = () => Object.values(plan).reduce((x, v) => x + (v || 0), 0);
    const problem = () => {
      if (used() !== dmg) return `Assign all ${dmg} damage (${dmg - used()} left).`;
      if (trample && (plan.player || 0) > 0 && blockers.some((b) => (plan[b.iid] || 0) < lethal(b))) return 'With trample, damage can go to the player only after every blocker has lethal damage.';
      return '';
    };
    const dlg = openDialog(`<span class="eyebrow">Combat damage</span><h3>Divide ${esc(cardName(a))}'s ${dmg} damage</h3>
      <p class="hint">${blockers.length > 1 ? 'Split it among the blockers however you like.' : ''}${trample ? ' With trample, anything beyond lethal for every blocker can go to the AI.' : ''}${deathtouch ? ' Deathtouch: 1 damage is lethal.' : ''}</p>
      <div class="as-list">${rows()}</div><p class="as-msg"></p>
      <div class="btns"><button class="primary" id="as-ok">Deal damage</button><button id="as-def">Default</button></div>`, { noClose: true });
    const sync = () => {
      $('.as-list', dlg).innerHTML = rows();
      const pr = problem();
      $('.as-msg', dlg).textContent = pr;
      $('#as-ok', dlg).disabled = !!pr;
    };
    dlg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-d]');
      if (b) {
        const k = b.dataset.k;
        const d = +b.dataset.d;
        if (d > 0 && used() >= dmg) {
          // take one from the player first, then from the blocker with the most
          const from = (plan.player || 0) > 0 && k !== 'player' ? 'player' : Object.keys(plan).filter((x) => x !== k && (plan[x] || 0) > 0).sort((x, y) => plan[y] - plan[x])[0];
          if (!from) return;
          plan[from]--;
        }
        plan[k] = Math.max(0, (plan[k] || 0) + d);
        sync();
        return;
      }
      if (e.target.closest('#as-def')) {
        plan = dflt();
        sync();
      } else if (e.target.closest('#as-ok') && !problem()) {
        closeDialog(true);
        resolve(plan);
      }
    });
    sync();
  });
// Attacking planeswalkers and battles: choose what each attacker goes after.
hooks.attackTargets = (attackers, options) =>
  new Promise((resolve) => {
    const sel = (iid) => `<select data-atk="${iid}">${options.map((o) => `<option value="${o.id}">${esc(o.label)}</option>`).join('')}</select>`;
    const dlg = openDialog(`<span class="eyebrow">Declare attackers</span><h3>What is each creature attacking?</h3>
      ${attackers.length > 1 ? `<label class="atk-row atk-all"><span><b>Send all at</b></span><select data-all><option value="">—</option>${options.map((o) => `<option value="${o.id}">${esc(o.label)}</option>`).join('')}</select></label>` : ''}
      <div class="atk-targets">${attackers.map((i) => `<label class="atk-row"><span>${esc(cardName(card(i)))} <small>${power(card(i))}/${toughness(card(i))}</small></span>${sel(i)}</label>`).join('')}</div>
      <div class="btns"><button class="primary" id="at-ok">Attack</button><button id="at-cancel">Back</button></div>`, { onClose: () => resolve(null) });
    const allSel = $('select[data-all]', dlg);
    if (allSel) allSel.addEventListener('change', () => { if (allSel.value) $$('select[data-atk]', dlg).forEach((el) => (el.value = allSel.value)); });
    $('#at-ok', dlg).addEventListener('click', () => {
      const out = {};
      $$('select[data-atk]', dlg).forEach((el) => (out[el.dataset.atk] = el.value));
      closeDialog(true);
      resolve(out);
    });
    $('#at-cancel', dlg).addEventListener('click', () => {
      closeDialog(true);
      resolve(null);
    });
  });
hooks.turnStarted = (pid) => {
  if (pid === 'p') flash('Your turn', G.s ? `Turn ${(G.s.turns || {}).p || G.s.turn}` : '');
};

export function cancelPending() {
  if (pendingRespond) pendingRespond('resolve');
  if (pendingBlocks) pendingBlocks();
  pendingRespond = null;
  pendingBlocks = null;
}

// Leaving the table (quit to the deck menu): drop every half-finished prompt without answering it, so the
// paused game code never continues, and clear the overlays that live outside the table (block lines, menu, toasts…).
export function teardownTable() {
  pendingRespond = null;
  pendingBlocks = null;
  pendingCombat = null;
  dropPrompts();
  casting = false;
  hoverIid = null;
  drag = null;
  closeMenu();
  for (const pid of [...popouts.keys()]) try { popIn(pid, false, true); } catch (e) { void e; }
  for (const id of ['block-lines']) { const el = document.getElementById(id); if (el) el.remove(); }
  document.querySelectorAll('.card.ghost').forEach((g) => g.remove());
  const b = $('#banner');
  if (b) { b.innerHTML = ''; b.hidden = true; }
  const sv = document.getElementById('stackview');
  if (sv) { sv.innerHTML = ''; sv.hidden = true; }
  document.body.classList.remove('banner-on', 'ai-turn', 'target-mode', 'block-mode', 'attack-mode', 'opp-popped', 'is-dragging');
  $('#flash').classList.remove('show');
  $('#toast').classList.remove('show');
  $('#preview').innerHTML = '';
  for (const id of ['my-panel', 'opp-panel']) { const el = document.getElementById(id); if (el) el.classList.remove('stack-target-player'); }
  { const w = document.getElementById('pod-opps'); if (w) { w.hidden = true; w.innerHTML = ''; delete w.dataset.key; delete w.dataset.game; } }
  document.body.classList.remove('pod', 'pod-all-away');
}

function flash(text, sub = '') {
  const el = $('#flash');
  el.innerHTML = `<div class="big">${esc(text)}</div>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}`;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
}

export function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2600);
}


// ------------------------------------------------------------ Arena-style casting
let casting = false;

export const playerChooser = {
  target(req) {
    if (!req.candidates.length && !(req.players || []).length) {
      toast('No legal targets.');
      return Promise.resolve(null);
    }
    return new Promise((resolve, reject) => {
      askTarget(req, resolve, reject);
      render();
    });
  },
  pickCards(req) {
    return new Promise((resolve, reject) => pickCardsDialog(req, resolve, reject));
  },
  scry({ n: count, surveil, pid }) {
    return scryDialog(count, surveil ? 'surveil' : 'scry', true, pid || 'p');
  },
  choose(req) {
    return new Promise((resolve) => {
      const dlg = openDialog(`<h3>${esc(req.prompt)}</h3>
        <div class="choices">${req.options
          .map((o, k) => `<button class="choice${o.cls ? ' ' + esc(o.cls) : ''}" data-k="${k}"><b>${esc(o.label)}</b>${o.detail ? `<span>${esc(o.detail)}</span>` : ''}</button>`)
          .join('')}</div>`, { noClose: true });
      dlg.addEventListener('click', (e) => {
        const b = e.target.closest('.choice');
        if (!b) return;
        closeDialog(true);
        resolve(+b.dataset.k);
      });
    });
  },
  async payUnless(amount, what, ward) {
    const src = manaSources('p');
    const pay = payCost(`{${amount}}`, src);
    if (!pay) return false;
    const body = ward ? `${what} — pay {${amount}} or your spell or ability is countered.` : `${what} — pay {${amount}} or your spell is countered.`;
    const yes = await confirmDialog({ title: `Pay {${amount}}?`, body }, `Pay {${amount}}`, 'Let it be countered');
    if (yes) applyPayment('p', pay);
    return yes;
  },
  confirm(title, body, info = {}) {
    const extra = info && info.cost ? ` (${String(info.cost).replace(/[{}]/g, '')})` : '';
    return confirmDialog({ title, body }, info && info.cost ? `Pay${extra}` : (info && info.yes) || 'Yes', info && info.cost ? "Don't" : (info && info.no) || 'No');
  },
  // "choose a card name": pick one the opponents have shown, or type any name
  chooseName(req) {
    return new Promise((resolve) => {
      const all = [...new Set(Object.values(DB).map((d) => d && d.name).filter(Boolean))].sort();
      const dlg = openDialog(`<h3>${esc(req.prompt)}</h3>
        ${req.suggestions.length ? `<p class="hint">Cards your opponents have shown:</p><div class="choices">${req.suggestions.map((n, k) => `<button class="choice" data-k="${k}"><b>${esc(n)}</b></button>`).join('')}</div>` : ''}
        <p class="hint">Or type any card name:</p>
        <input type="text" id="cn-in" list="cn-list" autocomplete="off" placeholder="Card name" style="width:100%">
        <datalist id="cn-list">${all.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
        <div class="btns"><button class="primary" id="cn-ok">Name it</button></div>`, { noClose: true });
      const done = (v) => { closeDialog(true); resolve(v); };
      dlg.addEventListener('click', (e) => {
        const b = e.target.closest('.choice');
        if (b) done(req.suggestions[+b.dataset.k]);
      });
      const ok = () => { const v = $('#cn-in', dlg).value.trim(); if (!v) return toast('Type a card name, or pick one above.'); const exact = all.find((n) => n.toLowerCase() === v.toLowerCase()); done(exact || v); };
      $('#cn-ok', dlg).addEventListener('click', ok);
      $('#cn-in', dlg).addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
    });
  },
  chooseNumber(req) {
    return askNumber(req.prompt, req.min ?? 0, { min: req.min ?? 0 }).then((v) => {
      if (v === null) throw new Cancelled();
      return Math.max(req.min ?? 0, Math.min(req.max ?? 99, v));
    });
  },
  chooseModes(req) {
    return new Promise((resolve, reject) => {
      const chosen = [];
      const dlg = openDialog(`<span class="eyebrow">${esc(req.src ? cardName(req.src) : '')}</span><h3>${esc(req.prompt)}</h3>
        <div class="choices modes">${req.modes
          .map((m, k) => `<button class="choice" data-k="${k}"><b>${esc(m.replace(/~/g, req.src ? cardName(req.src).split(',')[0] : 'it'))}</b></button>`)
          .join('')}</div>
        ${req.note ? `<p class="hint">${esc(req.note)}</p>` : ''}
        ${req.escalate ? `<p class="hint">Escalate: each mode after the first costs ${esc(req.escalate)} more.</p>` : ''}
        <div class="btns"><button class="primary" id="md-ok"></button><button id="md-cancel"${req.twoOrNone ? ' hidden' : ''}>Cancel</button></div>`, { noClose: true });
      const sync = () => {
        $$('.choice', dlg).forEach((b) => b.classList.toggle('on', chosen.includes(+b.dataset.k)));
        const ok = $('#md-ok', dlg);
        const short = (req.twoOrNone && chosen.length ? 2 : req.min ?? 1) - chosen.length; // how many more it still needs
        ok.disabled = short > 0 || chosen.length > req.max;
        ok.textContent = short > 0 ? (chosen.length ? `Choose ${short} more` : `Choose ${short}`) : chosen.length ? `Choose ${chosen.length}` : 'Choose none';
      };
      dlg.addEventListener('click', (e) => {
        const b = e.target.closest('.choice');
        if (!b) return;
        const k = +b.dataset.k;
        if (chosen.includes(k)) chosen.splice(chosen.indexOf(k), 1);
        else {
          if (req.max === 1) chosen.length = 0;
          if (chosen.length < req.max) chosen.push(k);
        }
        sync();
      });
      $('#md-ok', dlg).addEventListener('click', () => {
        closeDialog(true);
        resolve(chosen.sort((a, b) => a - b));
      });
      $('#md-cancel', dlg).addEventListener('click', () => {
        closeDialog(true);
        reject(new Cancelled());
      });
      sync();
    });
  },
};
hooks.playerChooser = playerChooser;
// every seat's chooser (yours and one per AI seat in this game)
Object.defineProperty(T, 'choosers', { configurable: true, get: () => seatChoosers(playerChooser) });

// ------------------------------------------------------------ Mindslaver: you control the AI's turn
// While you control the AI, every choice it would make (targets, modes, "may" questions, cards to pick) comes to you.
for (const k of ['target', 'pickCards', 'scry', 'choose', 'chooseModes', 'confirm', 'chooseNumber']) {
  const orig = aiChooser[k];
  aiChooser[k] = function (...a) {
    if (aiSlaved() && playerChooser[k]) {
      if (k === 'scry') return playerChooser.scry({ ...(a[0] || {}), pid: 'ai' });
      return playerChooser[k](...a);
    }
    return orig.apply(aiChooser, a);
  };
}

function slavedEnv() {
  return { ...aiEnv(hooks), respond: async () => 'resolve', aiCounter: async () => false, say: (m) => { toast(m); return false; } };
}
function aiAffordable(c, o) {
  const eff = effectiveCost('ai', c, o);
  return !!payCost((o.cost || '').replace(/\{X\}/g, ''), manaSources('ai', { convoke: hasKw(c, 'convoke'), improvise: hasKw(c, 'improvise'), delve: hasKw(c, 'delve'), self: c.iid }), { extraGeneric: eff.generic });
}
// Everything the AI could do right now in its main phase, for you to pick from.
function slavedActions() {
  const s = G.s;
  const out = [];
  const seen = new Set();
  const once = (key) => (seen.has(key) ? false : (seen.add(key), true));
  const main = s.step === 'main1' || s.step === 'main2';
  if (main && (s.landsPlayed || 0) < landsAllowed('ai')) {
    for (const c of cardsIn('ai', 'hand')) {
      const lo = landOptions('ai', c);
      if (lo.length && once('land:' + c.def)) out.push({ group: 'Play a land', c, label: lo[0].label || `Play ${cardName(c)}`, run: async () => playLand('ai', c.iid, lo[0].face) });
    }
  }
  for (const zone of ['hand', 'command', 'graveyard', 'exile']) {
    for (const c of cardsIn('ai', zone)) {
      for (const o of castOptions('ai', c)) {
        if (!timingOk('ai', c, o) || !aiAffordable(c, o) || !once(`cast:${zone}:${c.def}:${o.mode}:${o.face || 0}`)) continue;
        out.push({ group: zone === 'hand' ? 'Cast a spell' : 'Cast from ' + (zone === 'command' ? 'the command zone' : zone === 'graveyard' ? 'the graveyard' : 'exile'), c, label: o.label + (o.cost ? ' ' + o.cost : ''), run: async (env) => castSpell('ai', c.iid, o, env) });
      }
    }
  }
  for (const c of cardsIn('ai', 'battlefield')) {
    for (const ab of activatedAbilities(c)) {
      if (ab.kind === 'loyalty') {
        if (!main || loyaltyUsesLeft(c) <= 0 || (c.counters.loyalty || 0) + ab.cost < 0) continue;
      } else if (ab.kind === 'ability' || ab.kind === 'equip' || ab.kind === 'crew') {
        if (ab.tap && (c.tapped || (tapSick(c)))) continue;
        if (ab.mana && !payCost(ab.mana.replace(/\{X\}/g, ''), manaSources('ai', {}).filter((m) => m.iid !== c.iid || !ab.tap))) continue;
        if (ab.sorcery && !main) continue;
      } else continue;
      out.push({ group: 'Activate an ability', c, label: `${ab.label || ab.costText || (ab.mana || '')}: ${(ab.text || '').slice(0, 80)}`, run: async (env) => activateAbility('ai', c, ab, env) });
    }
  }
  return out;
}
function slavedDialog(post, acts) {
  return new Promise((resolve) => {
    const groups = [...new Set(acts.map((a) => a.group))];
    const dlg = openDialog(`<span class="eyebrow">You control the AI this turn</span>
      <h3>AI's ${post ? 'second' : 'first'} main phase — what should it do?</h3>
      <p class="hint">The AI's mana is tapped for it automatically. You make every choice its cards ask for.</p>
      ${acts.length ? groups.map((g) => `<h4 class="sl-group">${esc(g)}</h4><div class="sl-list">${acts.map((a, k) => (a.group === g ? `<button class="sl-act" data-k="${k}">${cardHTML(a.c, { small: true })}<span>${esc(a.label)}</span></button>` : '')).join('')}</div>`).join('') : '<p>Nothing the AI can do right now.</p>'}
      <div class="btns"><button class="primary" data-done="1">${post ? 'End the AI\'s turn' : 'Go to combat'}</button></div>`, { wide: true, noClose: true });
    dlg.addEventListener('click', (e) => {
      const b = e.target.closest('.sl-act, [data-done]');
      if (!b) return;
      closeDialog(true);
      resolve(b.dataset.done ? null : acts[+b.dataset.k]);
    });
  });
}
hooks.slavedMain = async (post) => {
  for (let guard = 0; guard < 80; guard++) {
    if (!aiSlaved() || G.s.winner) return;
    render();
    const pick = await slavedDialog(post, slavedActions());
    if (!pick) return;
    const snap = JSON.stringify({ s: G.s, nextId: 0 });
    try {
      await pick.run(slavedEnv());
    } catch (e) {
      if (e instanceof Cancelled) restoreInPlace(snap);
      else console.error(e);
    }
    await settle();
    render();
  }
};
// Declare the AI's attackers (and what each attacks) for it.
hooks.slavedAttack = () =>
  new Promise((resolve) => {
    const can = cardsIn('ai', 'battlefield').filter((c) => isCreature(c) && canAttack(c));
    if (!can.length) return resolve({ attackers: [], targets: {} });
    const foes = [{ id: 'p', label: 'You' }, ...cardsIn('p', 'battlefield').filter((c) => isType(c, 'Planeswalker') || isType(c, 'Battle')).map((c) => ({ id: c.iid, label: cardName(c) }))];
    const sel = (iid) => `<select data-atk="${iid}">${foes.map((o) => `<option value="${o.id}">${esc(o.label)}</option>`).join('')}</select>`;
    const dlg = openDialog(`<span class="eyebrow">You control the AI this turn</span><h3>Which of the AI's creatures attack?</h3>
      <div class="atk-targets">${can.map((c) => `<label class="atk-row"><input type="checkbox" data-pick="${c.iid}"> <span>${esc(cardName(c))} <small>${power(c)}/${toughness(c)}</small></span>${foes.length > 1 ? sel(c.iid) : ''}</label>`).join('')}</div>
      <div class="btns"><button class="primary" id="sl-atk">Attack</button><button id="sl-none">No attack</button></div>`, { noClose: true });
    $('#sl-atk', dlg).addEventListener('click', () => {
      const attackers = $$('[data-pick]', dlg).filter((x) => x.checked).map((x) => x.dataset.pick);
      const targets = {};
      for (const a of attackers) {
        const sl = $(`select[data-atk="${a}"]`, dlg);
        targets[a] = sl ? sl.value : 'p';
      }
      closeDialog(true);
      resolve({ attackers, targets });
    });
    $('#sl-none', dlg).addEventListener('click', () => {
      closeDialog(true);
      resolve({ attackers: [], targets: {} });
    });
  });
T.confirm = (title, body) => confirmDialog({ title, body }, 'Yes', 'No');
// Chaos Warp and other "reveal the top card" effects: show the revealed card(s) until you click OK
T.showReveal = ({ iids, src, title, detail }) => new Promise((resolve) => {
  const cs = (iids || []).map((i) => card(i)).filter(Boolean);
  if (!cs.length) return resolve();
  const dlg = openDialog(`<span class="eyebrow">${esc(src ? cardName(card(src.iid) || src) : '')}</span>
    <h3>${esc(title || 'Revealed')}</h3>
    ${detail ? `<p class="hint">${esc(detail)}</p>` : ''}
    <div class="zv-grid reveal-grid">${cs.map((c) => `<div class="zv-item">${cardHTML(c)}<span>${esc(cardName(c))}</span></div>`).join('')}</div>
    <div class="btns"><button class="primary" id="rv-ok">OK <kbd>Enter</kbd></button></div>`, { small: true, onClose: () => resolve() });
  const ok = $('#rv-ok', dlg);
  ok.addEventListener('click', () => { closeDialog(true); resolve(); });
  ok.focus();
});
// "Choose one at random" (Summon: Magus Sisters): show every mode with the one that was picked highlighted
T.showRandomMode = ({ src, pid, modes, picks }) => new Promise((resolve) => {
  if (aiSlaved() || !modes || !modes.length) return resolve();
  const name = src ? cardName(card(src.iid) || src) : '';
  const whose = pid === 'p' ? 'Your' : `${seatNameCap(pid)}'s`;
  const dlg = openDialog(`<span class="eyebrow">${esc(whose)} ${esc(name)}</span>
    <h3>Mode chosen at random</h3>
    <ul class="rm-modes">${modes.map((t, k) => `<li class="${picks.includes(k) ? 'chosen' : ''}">${picks.includes(k) ? '<span class="rm-tag">Chosen</span>' : ''}${esc(t.replace(/^•\s*/, '').replace(/~/g, name))}</li>`).join('')}</ul>
    <div class="btns"><button class="primary" id="rm-ok">OK <kbd>Enter</kbd></button></div>`, { small: true, onClose: () => resolve() });
  const ok = $('#rm-ok', dlg);
  ok.addEventListener('click', () => { closeDialog(true); resolve(); });
  ok.focus();
});
// triggers resolving in a row redraw at most once per frame (a board wipe with Blood Artists out is hundreds of triggers)
let renderQueued = false;
T.render = () => {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
};

// A long chain of triggers leaves the screen no time to draw, and the app looks frozen. Every quarter of a second it gets one frame.
// Clicks and keys in that instant are ignored: the chain isn't finished.
let lastBreath = 0, breathing = false;
T.breathe = async () => {
  const now = performance.now();
  if (now - lastBreath > 5000) lastBreath = now; // a new chain
  if (now - lastBreath < 250) return;
  breathing = true;
  try { await new Promise((done) => { const t = setTimeout(done, 60); requestAnimationFrame(() => setTimeout(() => { clearTimeout(t); done(); }, 0)); }); } finally { breathing = false; lastBreath = performance.now(); }
};
for (const k of ['click', 'dblclick', 'pointerdown', 'keydown', 'contextmenu']) window.addEventListener(k, (e) => { if (breathing) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);

function finishTarget(result) {
  const pt = takePrompt();
  render();
  if (pt) pt.resolve(result);
}
function cancelTarget() {
  const pt = currentPrompt();
  if (!pt || pt.req.forced) return;
  takePrompt();
  render();
  pt.reject(new Cancelled());
}

// card pickers say whose card each one is: the controller of a permanent, the owner of a card in another zone
function pickOwner(c) {
  return c.zone === 'battlefield' ? c.controller : c.owner;
}
function pickOwnerLabel(c) {
  const o = pickOwner(c);
  const who_ = o === 'p' ? 'Yours' : `${multiplayer() ? seatName(o) : 'AI'}'s`;
  const zone = { battlefield: '', graveyard: ' graveyard', exile: ' exile', hand: ' hand', library: ' library', command: ' command zone' }[c.zone] ?? '';
  return c.zone === 'battlefield' ? (o === 'p' ? 'Yours' : `${multiplayer() ? seatName(o) : 'The AI'}'s`) : (o === 'p' ? `Your${zone}` : `${who_}${zone}`);
}
function pickCardsDialog(req, resolve, reject) {
  const chosen = [];
  const min = req.min ?? 1;
  const max = req.max ?? 1;
  // Identical cards (eight Forests) show as one tile with a count, like Arena's search.
  const groups = [];
  for (const iid of req.cards) {
    const c = card(iid);
    // legend-rule choices show every copy separately (their counters may differ)
    // on the battlefield only truly identical permanents share a tile (same counters, tapped state, damage…), so a pile of
    // tokens where one has a -1/-1 counter shows as two tiles and you pick exactly the one you mean
    const key = req.purpose === 'legend' ? iid : c.zone === 'battlefield' ? (stackKey(c) ? 'bf:' + stackKey(c) + ':' + pickOwner(c) : iid) : c.def + ':' + (c.face || 0) + ':' + pickOwner(c) + ':' + c.zone;
    let g = groups.find((x) => x.key === key);
    if (!g) groups.push((g = { key, ids: [] }));
    g.ids.push(iid);
  }
  // whose card it is: yours first, then each other player's, then by name
  const ownRank = (c) => { const o = pickOwner(c); return o === 'p' ? 0 : 1 + seats().indexOf(o); };
  const mixed = new Set(req.cards.map((i) => pickOwner(card(i)) + ':' + card(i).zone)).size > 1 || req.cards.some((i) => pickOwner(card(i)) !== 'p');
  groups.sort((a, b) => ownRank(card(a.ids[0])) - ownRank(card(b.ids[0])) || cardName(card(a.ids[0])).localeCompare(cardName(card(b.ids[0]))));
  const dlg = openDialog(`
    <span class="eyebrow">${esc(req.src ? cardName(req.src) : '')}</span>
    <h3>${esc(req.prompt)}</h3>
    ${req.detail ? `<p class="hint pre-line">${esc(req.detail)}</p>` : ''}
    ${groups.length > 10 ? '<input class="filter" id="pk-filter" placeholder="Filter by name or type…" autocomplete="off">' : ''}
    <div class="zv-grid pick">${groups
      .map((g, k) => `<button class="zv-item" data-group="${k}">${cardHTML(card(g.ids[0]), { small: true, count: g.ids.length })}<span>${esc(cardName(card(g.ids[0])))}</span>${mixed ? `<small class="pk-owner">${esc(pickOwnerLabel(card(g.ids[0])))}</small>` : ''}<b class="pk-sel" hidden></b>${max > 1 && g.ids.length > 1 ? `<span class="pk-step"><i data-step="-1" title="One fewer">−</i><i data-step="1" title="One more">+</i></span>` : ''}</button>`)
      .join('')}${(req.players || [])
      .map((pl) => `<button class="zv-item pk-player" data-player="${esc(pl.key)}"><span class="pk-ptile"><b>👤</b>${pl.sub ? `<small>${esc(pl.sub)}</small>` : ''}</span><span>${esc(pl.label)}</span></button>`)
      .join('')}</div>
    <div class="btns"><button class="primary" id="pk-ok"></button>${max > 1 && req.cards.length + (req.players || []).length > 1 ? '<button id="pk-all">Select all</button>' : ''}${req.forced || T.inTrigger > 0 ? '' : '<button id="pk-cancel">Cancel spell</button>'}<span class="hint" id="pk-n"></span></div>`,
    { wide: true, noClose: true });
  // every pickable id that's currently visible (filter applied), cards first then players
  const allIds = () => [
    ...groups.filter((g, k) => !$(`[data-group="${k}"]`, dlg)?.hidden).flatMap((g) => g.ids),
    ...(req.players || []).map((p) => p.key),
  ];
  const sync = () => {
    $$('[data-group]', dlg).forEach((b) => {
      const g = groups[+b.dataset.group];
      const k = g.ids.filter((i) => chosen.includes(i)).length;
      b.classList.toggle('on', k > 0);
      const tag = $('.pk-sel', b);
      tag.hidden = !k || g.ids.length === 1;
      tag.textContent = `${k} chosen`;
      const st = $('.pk-step', b);
      if (st) {
        $('[data-step="-1"]', st).classList.toggle('off', !k);
        $('[data-step="1"]', st).classList.toggle('off', k >= g.ids.length || chosen.length >= max);
      }
    });
    $$('[data-player]', dlg).forEach((b) => b.classList.toggle('on', chosen.includes(b.dataset.player)));
    const all = $('#pk-all', dlg);
    if (all) all.textContent = allIds().every((i) => chosen.includes(i)) || chosen.length >= max ? 'Clear all' : 'Select all';
    const ok = $('#pk-ok', dlg);
    const bad = req.validate ? req.validate([...chosen]) : '';
    ok.disabled = chosen.length < min || chosen.length > max || !!bad;
    ok.textContent = chosen.length ? (req.chosenLabel || `Choose ${chosen.length}`) : req.okLabel || (min === 0 ? 'Choose none' : 'Choose');
    $('#pk-n', dlg).textContent = bad || (req.summary ? req.summary([...chosen]) : '') || (max > 1 ? `Pick ${min === max ? max : `up to ${max}`}. Identical cards are stacked: click a stack again (or use +) to take another copy.` : '');
  };
  dlg.addEventListener('click', (e) => {
    if (e.target.closest('#pk-all')) {
      // Select all (up to the maximum), or clear everything if it's already full
      e.stopPropagation();
      const ids = allIds();
      if (ids.every((i) => chosen.includes(i)) || chosen.length >= max) chosen.length = 0;
      else for (const i of ids) if (chosen.length < max && !chosen.includes(i)) chosen.push(i);
      sync();
      return;
    }
    const pb = e.target.closest('[data-player]');
    if (pb) {
      e.stopPropagation();
      const key = pb.dataset.player;
      if (chosen.includes(key)) chosen.splice(chosen.indexOf(key), 1);
      else if (max === 1) { chosen.length = 0; chosen.push(key); }
      else if (chosen.length < max) chosen.push(key);
      else toast(`You can choose at most ${max}.`);
      sync();
      return;
    }
    const b = e.target.closest('[data-group]');
    if (!b) return;
    e.stopPropagation();
    const g = groups[+b.dataset.group];
    const mine = g.ids.filter((i) => chosen.includes(i));
    const next = g.ids.find((i) => !chosen.includes(i));
    const step = e.target.closest('[data-step]');
    if (step) {
      // the −/+ buttons on a stack of identical cards: take one more copy, or put one back
      if (+step.dataset.step < 0) { if (mine.length) chosen.splice(chosen.indexOf(mine[mine.length - 1]), 1); }
      else if (next && chosen.length < max) chosen.push(next);
      else if (next) toast(`You can choose at most ${max}.`);
      sync();
      return;
    }
    if (max === 1) {
      const had = mine.length;
      chosen.length = 0;
      if (!had) chosen.push(g.ids[0]);
    } else if (next && chosen.length < max) chosen.push(next);
    else mine.forEach((i) => chosen.splice(chosen.indexOf(i), 1)); // full or out of copies: clear this stack
    sync();
  });
  const f = $('#pk-filter', dlg);
  if (f)
    f.addEventListener('input', () => {
      const q = f.value.toLowerCase();
      $$('[data-group]', dlg).forEach((el) => {
        const c = card(groups[+el.dataset.group].ids[0]);
        el.hidden = q && !(cardName(c) + ' ' + face(c).typeLine).toLowerCase().includes(q);
      });
    });
  $('#pk-ok', dlg).addEventListener('click', () => {
    closeDialog(true);
    resolve([...chosen]);
  });
  const cancel = $('#pk-cancel', dlg);
  if (cancel)
    cancel.addEventListener('click', () => {
      closeDialog(true);
      reject(new Cancelled());
    });
  sync();
}

function confirmDialog(text, yes, no) {
  return new Promise((resolve) => {
    const dlg = openDialog(`<h3>${esc(text.title)}</h3><p>${esc(text.body)}</p>
      <div class="btns"><button class="primary" id="cf-yes">${esc(yes)}</button><button id="cf-no">${esc(no)}</button></div>`,
      { small: true, onClose: () => resolve(false) });
    $('#cf-yes', dlg).addEventListener('click', () => {
      closeDialog(true);
      resolve(true);
    });
    $('#cf-no', dlg).addEventListener('click', () => {
      closeDialog(true);
      resolve(false);
    });
  });
}

// When the player may act: their own turn, or while the AI waits on them (its spell, its attack).
function canActNow() {
  if (G.s.phase !== 'play') return false;
  if (!run.aiBusy) return true;
  return !!(pendingRespond || pendingBlocks || pendingCombat);
}

// Pay a mana cost with your mana pool, untapped lands, rocks and dorks (and convoke/delve/improvise
// when the spell has them). Returns {payers, special, sacs, x}, or null if cancelled.
async function playerPay(pid, cost, label, opts = {}) {
  if (pid !== 'p') return aiPay(pid, cost, label, opts);
  cost = cost || '';
  const allSrc = manaSources('p', opts).filter((m) => !(opts.exclude || []).includes(m.iid));
  // "Auto-sacrifice Treasures" off: pay without Treasures (and other sacrifice-for-mana sources) unless you agree
  let src = allSrc;
  if (G.settings.autoTreasure === false && allSrc.some((m) => m.sac)) {
    const noSac = allSrc.filter((m) => !m.sac);
    const probe = (list) => payCost(cost.replace(/\{X\}/g, ''), list, { extraGeneric: opts.extraGeneric || 0, waterbend: opts.waterbend || 0 });
    if (probe(noSac) || /\{X\}/.test(cost)) src = noSac;
    else if (probe(allSrc)) {
      const need = probe(allSrc).sacs.length;
      const ok = await confirmDialog({ title: 'Use Treasures?', body: `Your other mana can't pay for ${label}. Sacrifice ${need} Treasure${need === 1 ? '' : 's'} (or other sacrifice-for-mana permanents) to pay?` }, 'Sacrifice and pay', 'Cancel');
      if (!ok) return null;
    }
  }
  const extra = opts.extraGeneric || 0;
  let x = 0;
  let pay;
  if (/\{X\}/.test(cost)) {
    const xs = (cost.match(/\{X\}/g) || []).length;
    if (opts.xFixed !== undefined) x = opts.xFixed;
    else {
      const base = payCost(cost.replace(/\{X\}/g, ''), src, { extraGeneric: extra, waterbend: opts.waterbend || 0 });
      const used = base ? base.payers.length + base.special.length : 0;
      let max = base ? Math.floor((totalMana(src) - used) / xs) : 0;
      if (opts.xOnly) while (max > 0 && !xPays(opts.xOnly, max * xs).some((w) => payCost(cost.replace(/\{X\}/g, '') + w, src, { extraGeneric: extra }))) max--; // "Spend only black mana on X"
      const v = await askNumber(`Choose X for ${label}`, Math.max(0, max), { min: 0, hint: `Your untapped mana can pay up to X = ${Math.max(0, max)}.` });
      if (v === null) return null;
      x = v;
    }
    pay = payCostKeep(cost.replace(/\{X\}/g, '') + (opts.xOnly ? xPays(opts.xOnly, x * xs).find((w) => payCost(cost.replace(/\{X\}/g, '') + w, src, { extraGeneric: extra })) || '' : ''), src, { extraGeneric: extra + (opts.xOnly ? 0 : x * xs), waterbend: opts.waterbend || 0, self: opts.self }, 'p');
  } else {
    // Phyrexian mana you could pay with mana: ask whether to pay 2 life instead
    let phyLife = 0;
    const phy = cost.match(/\{[WUBRGC]\/P\}|\{P\/[WUBRGC]\}/gi) || [];
    if (phy.length && !costBan('life') && payCost(cost, src, { extraGeneric: extra, waterbend: opts.waterbend || 0, noPhyLife: true })) {
      for (const sym of phy) {
        if (G.s.players.p.life - phyLife - 2 < 1) break;
        const col = sym.replace(/[{}\/P]/gi, '');
        const life = await confirmDialog({ title: label, body: `Pay {${col}/P} with 2 life instead of {${col}}?` }, 'Pay 2 life', `Pay {${col}}`);
        if (!life) continue;
        cost = cost.replace(sym, '');
        phyLife += 2;
      }
    }
    pay = payCostKeep(cost, src, { extraGeneric: extra, waterbend: opts.waterbend || 0, self: opts.self }, 'p');
    if (pay && phyLife) pay = { ...pay, phyLife: (pay.phyLife || 0) + phyLife };
  }
  if (!pay) {
    const shown = (cost.replace(/[{}]/g, '') || '0') + (extra > 0 ? ` + ${extra}` : extra < 0 ? ` − ${-extra}` : '');
    const ok = await confirmDialog(
      { title: 'Not enough mana', body: `You can't pay ${shown} for ${label} with your untapped permanents.` },
      'Do it anyway', 'Cancel'
    );
    if (!ok) return null;
    pay = { payers: [], special: [], sacs: [] };
  }
  return { ...pay, x };
}

function playerEnv(extra = {}) {
  return {
    choosers: seatChoosers(playerChooser),
    pay: playerPay,
    render: () => render(),
    wait: (ms) => hooks.wait(ms),
    aiCounter: (spell) => aiMaybeCounter(spell, hooks),
    say: (text) => {
      toast(text);
      return false;
    },
    ...extra,
  };
}
hooks.payFor = playerPay;
hooks.say = (t) => toast(t);
hooks.envFor = (pid) => (pid === 'p' ? playerEnv() : aiEnv(hooks));
T.castFree = (pid, iid, o = {}) => castFree(pid, iid, hooks.envFor(pid), o);
T.payMana = async (pid, cost, label, opts = {}) => {
  const p = await hooks.envFor(pid).pay(pid, cost, label, opts);
  if (!p) return false;
  applyPayment(pid, p);
  return true;
};

// Run fn with an undo point; if the player cancels (Esc / Cancel), roll everything back.
async function withRollback(fn) {
  if (casting) {
    toast('Finish the spell you are casting first.');
    return;
  }
  snapshot();
  const depth = G.undo.length;
  const queued = eventQueue.length;
  casting = true;
  try {
    await fn();
  } catch (e) {
    if (!(e instanceof Cancelled)) throw e;
    if (eventQueue.length > queued) eventQueue.length = queued; // the cancelled spell never happened, so nothing triggers
    restoreInPlace(G.undo[depth - 1]); // same object, so a paused AI turn carries on
    G.undo.length = depth - 1;
    G.redo = [];
    toast('Cancelled');
  } finally {
    casting = false; // (a prompt still showing belongs to someone else: a trigger of yours in an AI's turn waits for its answer)
    if (G.s) G.s.pstack = null;
    stateBased();
    render();
    refreshViewer();
  }
}

async function castByPlayer(iid, opts = {}) {
  await castInner(iid, opts);
  // your counterspell hit the AI's spell: let the AI's turn move on
  if (pendingRespond && ((G.s.stack && G.s.stack.countered) || (pendingRespondIid && (G.s.counteredIids || []).includes(pendingRespondIid)))) {
    const r = pendingRespond;
    pendingRespond = null;
    r('resolve');
  }
  settle();
}

// Ninjutsu and sneak: what this card can do right now, with your attack's blocks in and damage still to come
function strikeWays(c) {
  const cb = G.s && G.s.combat;
  if (!cb || cb.by !== 'p' || cb.stage !== 'damage' || !G.settings.arenaMode || c.owner !== 'p' || !['hand', 'command', 'graveyard'].includes(c.zone) || !unblockedAttackers('p').length) return [];
  return [
    ...zoneAbilities(c).filter((ab) => ab.kind === 'ninjutsu' && payCost(ab.mana, manaSources('p', { ability: true }))).map((ab) => ({ label: ab.label, run: () => zoneAbility(c, ab) })),
    ...castOptions('p', c).filter((o) => o.mode === 'sneak' && timingOk('p', c, o) && affordable(c, o)).map((o) => ({ label: `Sneak ${displayCost('p', c, o)}`, run: () => castByPlayer(c.iid, { option: o }) })),
  ];
}
const strikers = () => ['hand', 'command', 'graveyard'].flatMap((z) => cardsIn('p', z)).flatMap((c) => strikeWays(c).map((w, k) => ({ c, w, k })));
// Cards that glow while the AI waits on you: things you can cast right now and afford.
function respondable(c) {
  if (strikeWays(c).length) return true;
  if (!G.settings.arenaMode || !G.s || c.owner !== 'p' || !['hand', 'command', 'graveyard', 'exile'].includes(c.zone)) return false;
  if (!(pendingRespond || pendingBlocks || pendingCombat)) return false;
  return castOptions('p', c).some((o) => timingOk('p', c, o) && affordable(c, o) && (o.face || counterHasTarget({ ...c, castMode: o.mode }, 'p')));
}
function affordable(c, o) {
  const eff = effectiveCost('p', c, o);
  return !!payCost((o.cost || '').replace(/\{X\}/g, ''), manaSources('p', { convoke: hasKw(c, 'convoke'), improvise: hasKw(c, 'improvise'), delve: hasKw(c, 'delve'), self: c.iid }), { extraGeneric: eff.generic });
}

// Pick one of several ways to cast a card (adventure, flashback, dash, kicker-less…).
function chooseOption(c, options) {
  if (options.length === 1) return Promise.resolve(options[0]);
  return new Promise((resolve) => {
    const dlg = openDialog(`<span class="eyebrow">${esc(cardName(c))}</span><h3>How do you want to play it?</h3>
      <div class="choices">${options
        .map((o, k) => `<button class="choice" data-k="${k}"><b>${esc(o.label)}</b>${o.cost ? `<span>${manaSymbols(displayCost('p', c, o))}</span>` : ''}${o.why ? `<span>${esc(o.why)}</span>` : ''}</button>`)
        .join('')}</div>`, { onClose: () => resolve(null) });
    dlg.addEventListener('click', (e) => {
      const b = e.target.closest('.choice');
      if (!b) return;
      closeDialog(true);
      resolve(options[+b.dataset.k]);
    });
  });
}

async function castInner(iid, opts = {}) {
  const c = card(iid);
  if (!c) return;
  if (!G.settings.arenaMode || opts.faceDown || opts.tapped || opts.free) return playFromHand(iid, opts);
  if (!canActNow()) return toast('Wait until the AI gives you a chance to respond.');
  if (G.s.pstack) return toast('Finish the spell you are casting first.');
  const name = cardName(c);
  // lands (and the land side of modal double-faced cards)
  const lands = landsFrom('p', c) ? landOptions('p', c) : [];
  const casts = castOptions('p', c);
  const options = [
    ...lands.map((l) => ({ ...l, land: true, label: l.label })),
    ...casts,
  ];
  // after blocks, a Ninja sneaks in unless it could also just be cast now
  const ways = opts.option ? [] : strikeWays(c);
  if (ways.length === 1 && !casts.some((o) => o.mode !== 'sneak' && timingOk('p', c, o))) return ways[0].run();
  if (!options.length) { const why = castOnlyWhy('p', c) || castBan('p', c, {}, sorceryTime('p')) || landBan('p', c); if (why) return toast(why); }
  if (!options.length) return toast(`There's no way to cast ${name} from here — use the right-click menu to move it by hand.`);
  const opt = opts.option || (await chooseOption(c, options));
  if (!opt) return;
  if (opt.land) {
    const s = G.s;
    if (!(s.active === 'p' && (s.step === 'main1' || s.step === 'main2') && !s.stack && !run.aiBusy)) return toast('Lands can only be played in your main phase.');
    // one land a turn (more with Explore, Azusa…), from your hand or from exile alike
    if ((s.landsPlayed || 0) >= landsAllowed('p')) {
      const k = landsAllowed('p');
      return toast(k > 1 ? `You've already played your ${k} lands this turn.` : "You've already played a land this turn.");
    }
    act(() => playLand('p', iid, opt.face, opts.pos || {}));
    return;
  }
  if (!timingOk('p', c, opt)) return toast(`${name} can only be cast in your main phase when nothing else is happening.`);
  await withRollback(async () => {
    await castSpell('p', iid, opt, playerEnv({ pos: opts.pos }));
  });
}

async function activate(c, ab) {
  await activateInner(c, ab);
  settle();
}

async function activateInner(c, ab) {
  if (!canActNow()) return toast('Wait until the AI gives you a chance to respond.');
  if (ab.sorcery && !(G.s.active === 'p' && (G.s.step === 'main1' || G.s.step === 'main2') && !run.aiBusy)) return toast('Activate only as a sorcery.');
  return withRollback(async () => {
    const ok = await activateAbility('p', c, ab, playerEnv());
    if (ok === false) throw new Cancelled();
  });
}

async function zoneAbility(c, ab) {
  if (!canActNow()) return toast('Wait until the AI gives you a chance to respond.');
  if (ab.sorcery && !(G.s.active === 'p' && (G.s.step === 'main1' || G.s.step === 'main2') && !run.aiBusy)) return toast('Only at sorcery speed.');
  await withRollback(async () => {
    const ok = await useZoneAbility('p', c.iid, ab, playerEnv());
    if (ok === false) throw new Cancelled();
  });
  settle();
}

async function specialAction(fn) {
  await withRollback(async () => {
    const ok = await fn(playerEnv());
    if (ok === false) throw new Cancelled();
  });
  settle();
}

// ------------------------------------------------------------ player actions
function playFromHand(iid, opts = {}) {
  const c = card(iid);
  const d = DB[c.def];
  const fromCmd = c.zone === 'command';
  act(() => {
    if (fromCmd) G.s.players.p.tax[iid] = (G.s.players.p.tax[iid] || 0) + 1;
    if (!isPermanentCard(d) && !opts.faceDown) {
      move(iid, 'graveyard');
      log('p', `You cast ${nameTag(c)}.`);
      return;
    }
    if (isLand(c) && !opts.faceDown) {
      if (G.s.landPlayed && G.s.active === 'p') toast('That is your second land this turn.');
      if (G.s.active === 'p') {
        G.s.landsPlayed = (G.s.landsPlayed || 0) + 1;
        G.s.landPlayed = true;
      }
    }
    toBattlefield(iid, 'p', { faceDown: !!opts.faceDown, tapped: !!opts.tapped, ...(opts.pos || {}) });
    log('p', `You ${isLand(c) && !opts.faceDown ? 'play' : 'put'} ${opts.faceDown ? 'a card face down' : nameTag(c)}${fromCmd ? ` from the command zone (tax now +${commanderTax('p', iid)})` : ''}${isLand(c) ? '' : ' onto the battlefield'}.`);
  });
}

function toggleTap(iid) {
  const c = card(iid);
  // Arena-style: tapping your own mana source adds its mana to your pool ("floating" mana)
  if (G.settings.arenaMode && c && c.controller === 'p' && !c.tapped && manaAbility(c)) return floatMana(c);
  // Urza, Lord High Artificer / Relic of Legends: "Tap an untapped artifact you control: Add {U}." — tapping the artifact adds it
  if (G.settings.arenaMode && c && c.controller === 'p' && !c.tapped) { const tv = tapViaSource(c); if (tv) return floatMana(c, tv); }
  act(() => {
    // untapping a land you just tapped for mana takes that mana back out of the pool
    if (c.tapped && c.floated && c.floated.step === G.s.step && c.floated.turn === G.s.turn && G.s.pool) {
      for (const x of c.floated.syms) {
        const i = G.s.pool.p.lastIndexOf(x);
        if (i >= 0) G.s.pool.p.splice(i, 1);
      }
      // Loot's exhaust and its {G}, Springleaf Drum's other creature: undone too
      if (c.floated.exhaustKey && c.usedAbilities) { delete c.usedAbilities[c.floated.exhaustKey]; G.s.pool.p.push(...(c.floated.refund || [])); }
      if (c.floated.other && card(c.floated.other)) card(c.floated.other).tapped = false;
      delete c.floated;
    }
    c.tapped = !c.tapped;
  });
}

// another permanent's "Tap an untapped artifact/creature you control: Add …" ability that can tap this one for mana
function tapViaSource(c) {
  const v = manaSources('p').find((x) => x.iid === c.iid && x.relicVia);
  if (v) return { colors: v.colors, amount: 1, via: v.relicVia };
  for (const x of cardsIn('p', 'battlefield')) {
    if (x.phasedOut) continue;
    const um = oracle(x).match(/(?:^|\n)Tap an untapped (artifact|creature|legendary creature) you control: Add (one mana of any color|\{[WUBRGC]\})\./i);
    if (!um || c.tapped || c.zone !== 'battlefield') continue;
    const k = um[1].toLowerCase();
    if (k === 'artifact' ? !isType(c, 'Artifact') : !isCreature(c) || (k === 'legendary creature' && !/\bLegendary\b/.test((DB[c.def].typeLine || "")))) continue;
    return { colors: /any color/i.test(um[2]) ? ['W', 'U', 'B', 'R', 'G'] : [um[2][1]], amount: 1, via: x.iid };
  }
  return null;
}
async function floatMana(c, m0) {
  let m = m0 || manaAbility(c);
  // Shrine of the Forsaken Gods: the plain ability or the bigger, restricted one
  if (m.alts && m.alts.length) {
    const all = [m, ...m.alts].filter((x) => x.amount > 0 && x.colors.length);
    const k = all.length === 1 ? 0 : await playerChooser.choose({ prompt: `Tap ${cardName(c)} for…`, options: all.map((x) => ({ label: (x.colors.length > 1 ? `${x.amount > 1 ? x.amount + ' mana' : 'One mana'} of any of ${x.colors.map((q) => '{' + q + '}').join('')}` : `${'{' + (x.colors[0] || 'C') + '}'}`.repeat(x.amount || 1)) + (x.onlyFor ? (/^if:/.test(x.onlyFor) ? ` (only ${x.onlyFor.slice(3)})` : ` (only for ${x.onlyFor} spells)`) : '') })), aiPick: () => 0 });
    if (k === null || k === undefined || k < 0) return;
    m = { ...m, ...all[k], alts: undefined };
  }
  // Rugged Prairie & co.: {C}, or pay {R/W} from the pool for {R}{R}, {R}{W} or {W}{W}
  if (m.filterPair) {
    const [X, Y] = m.filterPair;
    const pool = ((G.s.pool && G.s.pool.p) || []).filter((x) => !poolSym(x).onlyFor);
    const canFilter = pool.some((x) => [X, Y, 'ANY'].includes(poolSym(x).col));
    const pairs = [[X, X], [X, Y], [Y, Y]];
    const opts = [...(m.amount ? [{ label: '{C}' }] : []), ...pairs.map((pp) => ({ label: `Pay {${X}/${Y}}: {${pp[0]}}{${pp[1]}}`, disabled: !canFilter, detail: canFilter ? '' : `needs {${X}} or {${Y}} in your pool` }))];
    if (!canFilter && !m.amount) return toast(`${cardName(c)} needs {${X}} or {${Y}} in your mana pool — tap another land first.`);
    if (!canFilter) toast(`${cardName(c)} taps for {C}. To get two colored mana, first put {${X}} or {${Y}} in your pool, then tap it.`);
    const k = canFilter ? await playerChooser.choose({ prompt: `Tap ${cardName(c)} for…`, options: opts, aiPick: () => 0 }) : 0;
    if (k === null || k === undefined || k < 0) return;
    const pk = m.amount ? k - 1 : k;
    m = pk < 0 ? { ...m, filterAlt: undefined, filterPair: undefined } : { ...m, filterAlt: undefined, filterPair: undefined, each: pairs[pk], colors: pairs[pk], amount: 2, actColors: [X, Y] };
  }
  // Prismatic Lens: plain {C}, or pay {1} from the pool for any color
  if (m.filterAlt) {
    const fa = m.filterAlt;
    const free = ((G.s.pool && G.s.pool.p) || []).filter((x) => !poolSym(x).onlyFor).length;
    if (free >= fa.activation) {
      const nm = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless' };
      const opts = [{ label: `{${m.colors[0]}}` }, ...fa.colors.map((x) => ({ label: `Pay {${fa.activation}}: ${nm[x]} {${x}}` }))];
      const k = await playerChooser.choose({ prompt: `Tap ${cardName(c)} for…`, options: opts, aiPick: () => 0 });
      if (k === null || k === undefined || k < 0) return;
      m = k === 0 ? { ...m, filterAlt: undefined } : { ...m, colors: [fa.colors[k - 1]], amount: 1, activation: fa.activation, filterAlt: undefined };
      // Opal Palace: remember its colored mana is in the pool (cast.js gives the commander its counters)
      if (k > 0 && /When you spend this mana to cast your commander, scry/i.test(oracle(c))) G.s.studyPool = { ...(G.s.studyPool || {}), p: 1 };
      if (k > 0 && /If you spend this mana to cast your commander/i.test(oracle(c))) G.s.opalPool = { ...(G.s.opalPool || {}), p: ((G.s.opalPool || {}).p || 0) + 1 };
    } else m = { ...m, filterAlt: undefined };
  }
  // Nyx Lotus: any color, as much as your devotion to it
  if (m.byColor) {
    const cols = Object.keys(m.byColor);
    const nm = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };
    const k = cols.length > 1 ? await playerChooser.choose({ prompt: `${cardName(c)}: choose a color`, options: cols.map((x) => ({ label: `${nm[x]} (${m.byColor[x]})` })), aiPick: () => 0 }) : 0;
    if (k === null || k === undefined || k < 0) return;
    m = { ...m, colors: [cols[k]], amount: m.byColor[cols[k]], byColor: undefined };
  }
  let syms = [];
  // Signets: pay their {1} out of the mana pool first
  if (m.activation) {
    const pool = ((G.s.pool && G.s.pool.p) || []).filter((x) => !poolSym(x).onlyFor);
    if (pool.length < m.activation) return toast(`${cardName(c)} needs {${m.activation}} to activate — tap a land for mana first, then tap ${cardName(c)}.`);
  }
  // Loot, the Pathfinder: "{G}, {T}: Add three mana…" — the {G} comes out of the pool
  if (m.actColor) {
    const pool = ((G.s.pool && G.s.pool.p) || []).filter((x) => !poolSym(x).onlyFor);
    if (!pool.some((x) => poolSym(x).col === m.actColor || poolSym(x).col === 'ANY')) return toast(`${cardName(c)} needs {${m.actColor}} in your mana pool — tap a source of {${m.actColor}} first, then tap ${cardName(c)}. (Exhaust: once per game.)`);
  }
  const names = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless' };
  if (m.each) syms = [...m.each];
  else if (m.combo && (m.amount || 1) > 1) {
    // "two mana in any combination of colors": pick each one
    for (let j = 0; j < m.amount; j++) {
      const k = await playerChooser.choose({ prompt: `${cardName(c)}: color of mana ${j + 1} of ${m.amount}?`, options: m.colors.map((x) => ({ label: names[x] || x })), aiPick: () => 0 });
      if (k === null || k === undefined || k < 0) return;
      syms.push(m.colors[k]);
    }
  } else {
    let col = m.colors[0];
    if (m.colors.length > 1) {
      const k = await playerChooser.choose({ prompt: `Tap ${cardName(c)} for which color?`, options: m.colors.map((x) => ({ label: names[x] || x })), aiPick: () => 0 });
      if (k === null || k === undefined || k < 0) return;
      col = m.colors[k] || col;
    }
    syms = Array.from({ length: m.amount || 1 }, () => col);
  }
  // restricted mana keeps its restriction in the pool (Orb of Dragonkind: Dragon spells only)
  syms = syms.map((x) => tagPoolSym(x, m));
  // Springleaf Drum: choose the creature to tap before anything happens
  let drumPick = null;
  let actPaid = [];
  if (m.tapOther) {
    const fod = tapFodder('p', m.tapOther, [c.iid]);
    if (!fod.length) return;
    [drumPick] = fod.length === 1 ? [fod[0].iid] : await playerChooser.pickCards({ prompt: `${cardName(c)}: tap which creature?`, cards: fod.map((x) => x.iid), min: 1, max: 1, purpose: 'tap', src: c });
    if (!drumPick) return;
  }
  act(() => {
    G.s.pool = G.s.pool || Object.fromEntries(seats().map((k) => [k, []]));
    if (m.activation) {
      // spend colorless first, then whatever is most plentiful
      for (let k = 0; k < m.activation; k++) {
        const pool = G.s.pool.p;
        // unrestricted mana only (colorless first)
        const free = pool.map((x, j) => ({ x, j })).filter((o) => !poolSym(o.x).onlyFor);
        const pick = free.find((o) => o.x === 'C') || free[0];
        if (!pick) break;
        const i = pick.j;
        pool.splice(i, 1);
      }
      log('p', `You pay {${m.activation}} to activate ${nameTag(c)}.`);
    }
    if (m.actColors) {
      // filter lands: spend one mana of either color from the pool
      const pool = G.s.pool.p;
      let j = pool.findIndex((x) => !poolSym(x).onlyFor && m.actColors.includes(poolSym(x).col));
      if (j < 0) j = pool.findIndex((x) => !poolSym(x).onlyFor && poolSym(x).col === 'ANY');
      if (j >= 0) pool.splice(j, 1);
      log('p', `You pay {${m.actColors.join('/')}} to activate ${nameTag(c)}.`);
    }
    if (m.actColor) {
      const pool = G.s.pool.p;
      let j = pool.findIndex((x) => !poolSym(x).onlyFor && poolSym(x).col === m.actColor);
      if (j < 0) j = pool.findIndex((x) => !poolSym(x).onlyFor && poolSym(x).col === 'ANY');
      if (j >= 0) actPaid = pool.splice(j, 1);
      c.usedAbilities = c.usedAbilities || {};
      c.usedAbilities[m.exhaustKey] = 'ever';
      log('p', `You pay {${m.actColor}} to activate ${nameTag(c)} (exhaust).`);
    }
    // Springleaf Drum: tap another creature too
    if (drumPick && card(drumPick)) { tapPerm(card(drumPick)); log('p', `You tap ${nameTag(card(drumPick))} for ${nameTag(c)}.`); }
    G.s.pool.p.push(...syms);
    if (isType(c, 'Artifact')) { G.s.artPool = G.s.artPool || {}; G.s.artPool.p = (G.s.artPool.p || 0) + syms.length; } // Chaos Control
    tapPerm(c);
    c.floated = { syms, step: G.s.step, turn: G.s.turn, ...(m.exhaustKey ? { exhaustKey: m.exhaustKey, refund: actPaid } : {}), ...(drumPick ? { other: drumPick } : {}) };
    log('p', `You tap ${nameTag(c)} for ${manaSymbols(syms.map((x) => `{${poolSym(x).col}}`).join(''))}${m.onlyFor ? ` (only for ${m.onlyFor === 'abilities' ? 'abilities' : m.onlyFor === 'artifactOrAbility' ? 'artifact spells and abilities' : m.onlyFor === 'fromExile' ? 'spells cast from exile' : m.onlyFor + ' spells' + (m.abilitiesOf ? ' or abilities' : '')})` : ''}.`);
    if (m.sac && hasSubtype(c, 'Treasure')) { const tp0 = G.s.treasurePool && G.s.treasurePool.pid === 'p' && G.s.treasurePool.turn === G.s.turn ? G.s.treasurePool.n || 1 : 0; G.s.treasurePool = { pid: 'p', turn: G.s.turn, n: tp0 + syms.length }; } // Rain of Riches, Mr. House: how much Treasure mana floats
    queueEvent({ type: 'manaTapped', iid: c.iid, pid: 'p', land: isLand(c), artifact: isType(c, 'Artifact'), amount: (manaAbility({ ...c, tapped: false, sick: false }) || {}).amount || 1 });
    { const rm = oracle(c).match(/\{T\}: Add [^.\n]+\. You get (two|three|one|a|\d+) rad counters?\./i); if (rm) { const k = { a: 1, one: 1, two: 2, three: 3 }[rm[1].toLowerCase()] || +rm[1] || 1; G.s.players.p.counters.rad = (G.s.players.p.counters.rad || 0) + k; log('p', `You get ${k} rad counters.`); } } // Harold and Bob
    { const hm = oracle(c).match(/\{T\}(?:, [^:\n]+)?: Add [^.\n]+\. Put an? ([a-z-]+) counter on (?:~|this land|this artifact|this permanent)\./i); if (hm && c.zone === 'battlefield') addCounters(c, hm[1].toLowerCase(), 1); } // Eumidian Hatchery
    if (m.sac) sacrifice(c.iid);
    if (m.energy && m.energy.length && syms.some((x) => m.energy.includes(poolSym(x).col) || poolSym(x).col === 'ANY')) {
      G.s.players.p.counters.energy = Math.max(0, (G.s.players.p.counters.energy || 0) - (m.energyNeed || 1));
      if (G.s.ts && G.s.ts.p) G.s.ts.p.energyPaid = (G.s.ts.p.energyPaid || 0) + (m.energyNeed || 1);
      log('p', `${nameTag(c)}: you pay ${m.energyNeed || 1} energy.`);
    }
    if (m.painCounter && m.pain && syms.some((x) => m.pain.includes(String(x).split('@')[0]))) {
      // Vivid lands: the any-color ability removes a charge counter instead of dealing damage
      if ((c.counters || {})[m.painCounter] > 0) { c.counters[m.painCounter]--; if (!c.counters[m.painCounter]) delete c.counters[m.painCounter]; }
      log('p', `${nameTag(c)}: you remove a ${m.painCounter} counter for any-color mana.`);
    } else if (m.pain && syms.some((x) => m.pain.includes(x))) {
      changeLife('p', -1, false);
      log('p', `${nameTag(c)} costs you 1 life.`);
    }
    const gain = manaLifeGain(c);
    if (gain) {
      changeLife('p', gain, false);
      log('p', `${nameTag(c)}: you gain ${gain} life.`);
    }
  });
}

function sendTo(iid, zone, opts = {}) {
  const c = card(iid);
  if (!c) return;
  const label = { hand: 'hand', graveyard: 'graveyard', exile: 'exile', library: opts.to === 'bottom' ? 'bottom of library' : 'top of library', command: 'command zone' }[zone];
  act(() => {
    const nm = nameTag(c);
    const whose = c.owner === 'ai' ? "the AI's " : 'your ';
    const from = c.zone;
    move(iid, zone, opts);
    if (from !== zone || zone === 'library') log('p', `${nm} → ${zone === 'hand' && c.owner === 'ai' ? "the AI's hand" : whose + label}.`);
  });
}

async function askNumber(title, def = 1, opts = {}) {
  return new Promise((resolve) => {
    const dlg = openDialog(`
      <form class="numform">
        <h3>${esc(title)}</h3>
        ${opts.hint ? `<p class="hint">${esc(opts.hint)}</p>` : ''}
        <input id="num-input" type="number" value="${def}" ${opts.min !== undefined ? `min="${opts.min}"` : ''} step="1" autofocus>
        <div class="btns"><button type="submit" class="primary">OK</button><button type="button" data-close>Cancel</button></div>
      </form>`, { small: true, onClose: () => resolve(null) });
    const input = $('#num-input', dlg);
    input.select();
    $('form', dlg).addEventListener('submit', (e) => {
      e.preventDefault();
      const v = parseInt(input.value, 10);
      closeDialog(true);
      resolve(Number.isFinite(v) ? v : null);
    });
  });
}

// ------------------------------------------------------------ dialogs
let dialogClose = null;
export function openDialog(html, opts = {}) {
  closeDialog();
  const wrap = $('#dialog');
  wrap.innerHTML = `<div class="dlg ${opts.wide ? 'wide' : ''} ${opts.small ? 'small' : ''}" role="dialog" aria-modal="true">${opts.noClose ? '' : '<button class="dlg-x" data-close aria-label="Close">×</button>'}${html}</div>`;
  wrap.hidden = false;
  dialogClose = opts.onClose || null;
  wrap.dataset.noclose = opts.noClose ? '1' : '';
  return $('.dlg', wrap);
}
export function closeDialog(silent) {
  const wrap = $('#dialog');
  { const z = document.getElementById('mull-zoom'); if (z) z.hidden = true; }
  if (wrap.hidden) return;
  wrap.hidden = true;
  wrap.innerHTML = '';
  const cb = dialogClose;
  dialogClose = null;
  if (cb && !silent) cb();
}
const dialogOpen = () => !$('#dialog').hidden;

function zoneViewer(pid, zone, opts = {}) {
  const ids = opts.ids || [...zoneOf(pid, zone)].reverse(); // top first
  const title = opts.title || `${pid === 'p' ? 'Your' : seatPoss(pid)} ${zone}`;
  const dlg = openDialog(`
    <h3>${esc(title)} <small>${ids.length} card${ids.length === 1 ? '' : 's'}</small></h3>
    ${opts.filter !== false && ids.length > 8 ? '<input class="filter" id="zv-filter" placeholder="Filter by name or type…" autocomplete="off">' : ''}
    <div class="zv-grid">${ids.map((i) => `<div class="zv-item" data-iid="${i}">${cardHTML(card(i), { small: true })}<span>${esc(cardName(card(i)))}</span></div>`).join('') || '<p class="hint">Empty.</p>'}</div>
    ${opts.footer || ''}`, { wide: true });
  const f = $('#zv-filter', dlg);
  if (f) {
    f.focus();
    f.addEventListener('input', () => {
      const q = f.value.toLowerCase();
      $$('.zv-item', dlg).forEach((el) => {
        const c = card(el.dataset.iid);
        el.hidden = q && !(cardName(c) + ' ' + face(c).typeLine).toLowerCase().includes(q);
      });
    });
  }
  dlg.dataset.viewer = opts.ids ? `${pid}:static` : `${pid}:${zone}`;
  dlg._view = { pid, zone, opts };
  return dlg;
}

function refreshViewer() {
  const dlg = $('#dialog .dlg');
  if (!dlg || !dlg.dataset.viewer) return;
  const [pid, zone] = dlg.dataset.viewer.split(':');
  if (zone === 'library-search') return searchLibrary();
  if (zone === 'static') {
    const v = dlg._view;
    const ids = v.opts.ids.filter((i) => card(i) && card(i).zone === v.zone && card(i).owner === v.pid);
    return zoneViewer(v.pid, v.zone, { ...v.opts, ids });
  }
  zoneViewer(pid, zone);
}

function searchLibrary() {
  const dlg = zoneViewer('p', 'library', {
    title: 'Search your library',
    ids: [...zoneOf('p', 'library')].sort((a, b) => cardName(card(a)).localeCompare(cardName(card(b)))),
    footer: '<div class="btns"><button class="primary" data-act="shuffle-close">Shuffle and close</button></div>',
  });
  dlg.dataset.viewer = 'p:library-search';
}

function scryDialog(n, mode = 'scry', inEffect = false, who = 'p') {
  return new Promise((resolve) => {
  const ids = libTop(who, n);
  if (!ids.length) return resolve();
  const state = ids.map((iid) => ({ iid, dest: 'top' }));
  const draw_ = () => {
    const dlg = openDialog(`
      <h3>${mode === 'surveil' ? 'Surveil' : 'Scry'} ${ids.length}</h3>
      <p class="hint">First card listed ends up on top. Choose where each card goes.</p>
      <div class="scry-list">${state
        .map((st, k) => `<div class="scry-row" data-k="${k}">
          <div class="scry-card">${cardHTML(card(st.iid), { small: true })}</div>
          <div class="scry-name">${esc(cardName(card(st.iid)))}</div>
          <div class="seg">${(mode === 'surveil' ? ['top', 'graveyard'] : ['top', 'bottom'])
            .map((d) => `<button class="${st.dest === d ? 'on' : ''}" data-dest="${d}">${d === 'top' ? 'Top' : d === 'bottom' ? 'Bottom' : 'Graveyard'}</button>`)
            .join('')}</div>
          <div class="seg arrows"><button data-move="-1" aria-label="Move up">↑</button><button data-move="1" aria-label="Move down">↓</button></div>
        </div>`)
        .join('')}</div>
      <div class="btns"><button class="primary" id="scry-done">Done</button></div>`, { wide: true, noClose: inEffect });
    $$('.scry-row', dlg).forEach((row) => {
      const k = +row.dataset.k;
      row.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.dest) state[k].dest = b.dataset.dest;
        if (b.dataset.move) {
          const j = k + +b.dataset.move;
          if (j >= 0 && j < state.length) [state[k], state[j]] = [state[j], state[k]];
        }
        draw_();
      });
    });
    $('#scry-done', dlg).addEventListener('click', () => {
      (inEffect ? (fn) => { fn(); render(); } : act)(() => {
        const tops = state.filter((x) => x.dest === 'top').map((x) => x.iid);
        const bottoms = state.filter((x) => x.dest === 'bottom').map((x) => x.iid);
        const gys = state.filter((x) => x.dest === 'graveyard').map((x) => x.iid);
        // remove all, then rebuild order: last pushed = top
        for (const iid of [...tops].reverse()) move(iid, 'library');
        for (const iid of bottoms) move(iid, 'library', { to: 'bottom' });
        for (const iid of gys) move(iid, 'graveyard');
        log(who, `${who === 'p' ? 'You' : 'The AI (you choose)'} ${mode} ${state.length}: ${tops.length} on top${mode === 'surveil' ? '' : `, ${bottoms.length} on the bottom`}${gys.length ? `, ${gys.length} to the graveyard` : ''}.`);
      });
      closeDialog(true);
      resolve();
    });
  };
  draw_();
  });
}

async function tokenDialog() {
  const deckTokens = [
    ...new Set(
      Object.values(G.s.cards)
        .filter((c) => c.owner === 'p')
        .flatMap((c) => DB[c.def].tokens)
        .filter((id) => DB[id])
    ),
  ];
  const quick = ['Treasure', 'Clue', 'Food', 'Soldier', 'Zombie', 'Goblin', 'Saproling', 'Spirit', 'Beast', 'Elf Warrior', 'Thopter', 'Human'];
  const dlg = openDialog(`
    <h3>Create a token</h3>
    <form id="tok-form" class="tok-search"><input id="tok-q" placeholder="Search tokens, e.g. “3/3 beast” or “treasure”" autocomplete="off">
      <label class="tok-count">Count <input id="tok-n" type="number" min="1" value="1"></label>
      <button class="primary" type="submit">Search</button></form>
    <div class="chips">${quick.map((q) => `<button class="chip" data-q="${q}">${q}</button>`).join('')}</div>
    ${deckTokens.length ? `<h4>From your deck</h4><div class="zv-grid" id="tok-deck">${deckTokens.map((id) => tokenTile(id)).join('')}</div>` : ''}
    <h4 id="tok-res-h" hidden>Results</h4><div class="zv-grid" id="tok-res"></div>
    <h4>Quick blank token</h4>
    <form id="tok-blank" class="tok-search"><input id="tok-bname" placeholder="Name" value="Creature">
      <input id="tok-bp" type="number" value="1" aria-label="Power" class="pt-in"> / <input id="tok-bt" type="number" value="1" aria-label="Toughness" class="pt-in">
      <button type="submit">Create</button></form>`, { wide: true });
  const run_ = async (q) => {
    $('#tok-res', dlg).innerHTML = '<p class="hint">Searching Scryfall…</p>';
    $('#tok-res-h', dlg).hidden = false;
    try {
      const res = await searchTokens(q);
      $('#tok-res', dlg).innerHTML = res.map((d) => tokenTile(d.id)).join('') || '<p class="hint">No tokens found.</p>';
    } catch (e) {
      $('#tok-res', dlg).innerHTML = `<p class="hint err">${esc(e.message)}</p>`;
    }
  };
  $('#tok-form', dlg).addEventListener('submit', (e) => {
    e.preventDefault();
    run_($('#tok-q', dlg).value);
  });
  dlg.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (chip) {
      $('#tok-q', dlg).value = chip.dataset.q;
      run_(chip.dataset.q);
    }
    const t = e.target.closest('.tok-tile');
    if (t) {
      const n = Math.max(1, parseInt($('#tok-n', dlg).value, 10) || 1);
      act(() => {
        createToken(t.dataset.def, 'p', n);
        log('p', `You create ${n} ${esc(DB[t.dataset.def].name)} token${n > 1 ? 's' : ''}.`);
      });
      toast(`Created ${n} ${DB[t.dataset.def].name}`);
    }
  });
  $('#tok-blank', dlg).addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = genericTokenDef($('#tok-bp', dlg).value, $('#tok-bt', dlg).value, $('#tok-bname', dlg).value || 'Token');
    const n = Math.max(1, parseInt($('#tok-n', dlg).value, 10) || 1);
    act(() => {
      createToken(id, 'p', n);
      log('p', `You create ${n} ${esc(DB[id].name)} token${n > 1 ? 's' : ''}.`);
    });
    toast(`Created ${n} ${DB[id].name}`);
  });
  $('#tok-q', dlg).focus();
}

function tokenTile(id) {
  const d = DB[id];
  const f = d.faces[0];
  return `<button class="tok-tile" data-def="${id}" title="${esc(d.name)} — ${esc(f.typeLine)}">
    ${f.img ? `<img src="${f.img}"${srcset(f.img)} alt="" loading="lazy">` : `<div class="tok-blank">${esc(d.name)}</div>`}
    <span>${esc(d.name)}${f.power !== undefined && f.power !== null ? ` ${esc(f.power)}/${esc(f.toughness)}` : ''}</span></button>`;
}

export function helpDialog() {
  const rows = [
    ['Enter / Space', 'Next step · confirm attacks, blocks, “let it resolve”'],
    ['Shift + Enter', 'Pass the turn'],
    ['D', 'Draw a card'],
    ['U', 'Untap all your permanents'],
    ['S', 'Shuffle your library'],
    ['C', 'Create a token'],
    ['L', 'Search your library'],
    ['Ctrl/⌘ + Z', 'Undo (Shift for redo)'],
    ['Hover + T', 'Tap / untap the hovered card'],
    ['Hover + G / X / H', 'Send hovered card to graveyard / exile / hand'],
    ['Hover + B', 'Put hovered card on the bottom of your library'],
    ['Hover + F', 'Flip (double-faced) / turn face up'],
    ['Hover + = / −', 'Add / remove a +1/+1 counter'],
    ['Double-click', 'Cast a card from your hand or command zone (pays mana, asks for targets)'],
    ['/ or Ctrl/⌘ + F', 'Find a card or a line in the log'],
    ['Esc', 'Cancel the spell you are casting'],
    ['Right-click', 'Card and pile menus'],
    ['?', 'This list'],
  ];
  openDialog(`<h3>Shortcuts</h3><table class="keys">${rows.map(([k, v]) => `<tr><td><kbd>${k}</kbd></td><td>${v}</td></tr>`).join('')}</table>
  <p class="hint">Mouse: click a library to draw, click a graveyard or exile to browse it, click a card on your battlefield to tap it. During combat, clicks pick attackers and blockers instead.</p>`);
}

// ------------------------------------------------------------ context menu
function openMenu(x, y, items) {
  for (const d of [document, ...popDocs()]) if (d !== menuDoc && d.querySelector('#menu')) d.querySelector('#menu').hidden = true;
  const m = menuDoc.querySelector('#menu') || document.querySelector('#menu');
  const window = m.ownerDocument.defaultView;
  m.innerHTML = items
    .map((it) => {
      if (it === '-') return '<hr>';
      if (it.head) return `<div class="mhead">${it.head}</div>`;
      return `<button data-k="${items.indexOf(it)}" ${it.disabled ? 'disabled' : ''}>${it.label}${it.key ? `<kbd>${it.key}</kbd>` : ''}</button>`;
    })
    .join('');
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px';
  m.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
  m.onclick = (e) => {
    const b = e.target.closest('button[data-k]');
    if (!b) return;
    closeMenu();
    items[+b.dataset.k].fn();
  };
}
function closeMenu() {
  $$('#menu').forEach((m) => (m.hidden = true));
}

function counterItems(c) {
  const add = (k, d) => () => act(() => {
    c.counters[k] = Math.max(0, (c.counters[k] || 0) + d);
    if (!c.counters[k]) delete c.counters[k];
  });
  const items = [
    { label: 'Add +1/+1 counter', key: '=', fn: add('+1/+1', 1) },
    { label: 'Remove +1/+1 counter', key: '−', fn: add('+1/+1', -1), disabled: !c.counters['+1/+1'] },
    { label: 'Add −1/−1 counter', fn: add('-1/-1', 1) },
  ];
  if (c.counters['-1/-1']) items.push({ label: 'Remove −1/−1 counter', fn: add('-1/-1', -1) });
  if (isType(c, 'Planeswalker') || c.counters.loyalty !== undefined) {
    items.push({ label: 'Loyalty +1', fn: add('loyalty', 1) }, { label: 'Loyalty −1', fn: add('loyalty', -1) });
  }
  items.push({
    label: 'Other counter…',
    fn: async () => {
      const dlg = openDialog(`<form class="numform"><h3>Add counters</h3>
        <input id="ctr-name" placeholder="Counter name (charge, time, oil…)" value="charge" autocomplete="off">
        <input id="ctr-n" type="number" value="1">
        <div class="btns"><button class="primary" type="submit">Add</button><button type="button" data-close>Cancel</button></div></form>`, { small: true });
      $('#ctr-name', dlg).select();
      $('form', dlg).addEventListener('submit', (e) => {
        e.preventDefault();
        const k = $('#ctr-name', dlg).value.trim() || 'counter';
        const n = parseInt($('#ctr-n', dlg).value, 10) || 0;
        closeDialog(true);
        add(k, n)();
      });
    },
  });
  return items;
}

function menuForCard(c, x, y) {
  const mine = isMine(c);
  const items = [];
  const d = DB[c.def];
  items.push({ head: esc(cardName(c)) });
  if (c.zone === 'battlefield' && mine) {
    if (G.settings.arenaMode && !c.faceDown) {
      // Loot, the Pathfinder: its exhaust mana ability ("Exhaust — {G}, {T}: Add three mana of any one color.")
      const xm = oracle(c).match(/(?:^|\n)(Exhaust\s*[—-]\s*\{[WUBRG]\}, \{T\}: Add [^.\n]+\.)/);
      if (xm && c.controller === 'p') {
        const key = 'mana:' + xm[1].trim();
        const spentX = c.usedAbilities && c.usedAbilities[key] === 'ever';
        if (spentX) items.push({ label: `<span class="ab spent">${esc(xm[1])} <i>(already used)</i></span>`, fn: () => toast(`Exhaust abilities can only be activated once.`) });
        else items.push({ label: `<span class="ab">${esc(xm[1])}</span>`, fn: () => (manaAbility(c) ? floatMana(c) : toast(c.tapped ? `${cardName(c)} is tapped.` : `${cardName(c)} can't use that right now.`)) });
      }
      // Urza: tap an artifact that has its own mana ability (Sol Ring) for {U} instead
      { const tv = !c.tapped && manaAbility(c) && tapViaSource(c); if (tv) items.push({ label: `<span class="ab">Tap for ${tv.colors.length > 1 ? 'one mana of any color' : '{' + tv.colors[0] + '}'} (${esc(cardName(card(tv.via)).split(',')[0])})</span>`, fn: () => floatMana(c, tv) }); }
      const abs = activatedAbilities(c);
      for (const ab of abs) {
        const short = cardName(c).split(',')[0];
        const label = (ab.kind === 'loyalty' ? `${ab.label}: ${ab.text}`
          : ab.kind === 'equip' ? `Equip ${ab.mana}` : ab.kind === 'reconfigure' ? `Reconfigure ${ab.mana}` : ab.kind === 'fortify' ? `Fortify ${ab.mana}`
          : ab.kind === 'crew' ? `Crew ${ab.n}` : ab.kind === 'saddle' ? `Saddle ${ab.n}` : ab.kind === 'station' ? 'Station (tap creatures)'
          : ab.kind === 'craft' ? `Craft ${ab.mana} (exile ${ab.more ? ab.min + '+' : ab.min} ${ab.filter}s)` : ab.kind === 'levelup' ? `Level up ${ab.mana}` : ab.kind === 'classlevel' ? `${ab.mana}: Level ${ab.level}`
          : `${ab.costText}: ${ab.text}`).replace(/~/g, short);
        // Exhaust: say so, and show it as spent once it's been used
        const spent = (ab.exhaust || ab.ever) && usedUp(c, ab);
        const lab = (ab.word ? `${ab.word[0].toUpperCase()}${ab.word.slice(1)} — ` : '') + label;
        if (spent) { items.push({ label: `<span class="ab spent">${esc(lab.length > 60 ? lab.slice(0, 58) + '…' : lab)} <i>(already used)</i></span>`, fn: () => toast(`${ab.word === 'power-up' ? 'Power-up' : 'Exhaust'} abilities can only be activated once.`) }); continue; }
        items.push({ label: `<span class="ab">${esc(lab.length > 70 ? lab.slice(0, 68) + '…' : lab)}</span>`, fn: () => activate(c, ab) });
      }
      if (abs.length || (xm && c.controller === 'p')) items.push('-');
    }
    items.push({ label: c.tapped ? 'Untap' : 'Tap', key: 'T', fn: () => toggleTap(c.iid) });
    if (d.doubleFaced || d.faces.length > 1) items.push({ label: 'Transform / flip', key: 'F', fn: () => act(() => (c.face = c.face ? 0 : 1)) });
    if (c.faceDown && G.settings.arenaMode && /(?:^|\n)(?:Morph|Megamorph|Disguise)(?: \{|—)/.test(oracle({ ...c, faceDown: false }))) {
      const m = oracle({ ...c, faceDown: false }).match(/(?:^|\n)(Morph|Megamorph|Disguise)[ —]((?:\{[^}]+\})+|[^\n(.]+)/);
      items.push({ label: `Turn face up — ${m[1]} ${manaSymbols(m[2])}`, fn: () => specialAction((env) => turnFaceUp('p', c, env)) });
    }
    if (c.faceDown && G.settings.arenaMode && c.manifested && /Creature/.test(DB[c.def].faces[0].typeLine))
      items.push({ label: `Turn face up — pay ${manaSymbols(DB[c.def].faces[0].manaCost)}`, fn: () => specialAction((env) => turnFaceUp('p', c, env)) });
    items.push({ label: c.faceDown ? 'Turn face up (free)' : 'Turn face down', fn: () => act(() => (c.faceDown = !c.faceDown)) });
    if (isCreature(c) && sculptors().length)
      for (const sec of SECTORS) if (c.sector !== sec) items.push({ label: `Move to ${SECTOR_SIGN[sec]} ${sec} sector`, fn: () => act(() => (c.sector = sec)) });
    items.push('-', ...counterItems(c));
    if (isCreature(c)) {
      items.push({
        label: 'Set P/T modifier…',
        fn: async () => {
          const p = await askNumber('Power modifier (e.g. 2 or −1)', c.ptMod ? c.ptMod.p : 0);
          if (p === null) return;
          const t = await askNumber('Toughness modifier', c.ptMod ? c.ptMod.t : 0);
          if (t === null) return;
          act(() => (c.ptMod = p || t ? { p, t } : null));
        },
      });
    }
    items.push({
      label: 'Create a token copy',
      fn: () => act(() => {
        const [t] = createToken(c.def, 'p', 1);
        card(t).face = c.face || 0;
        log('p', `You create a token copy of ${nameTag(c)}.`);
      }),
    });
    if (isLegendary(c))
      items.push({
        label: "Create a token copy that isn't legendary",
        fn: () => act(() => {
          const [t] = createToken(c.def, 'p', 1);
          Object.assign(card(t), { face: c.face || 0, notLegendary: true });
          log('p', `You create a non-legendary token copy of ${nameTag(c)}.`);
        }),
      });
    if (G.s.combat && G.s.combat.by === 'p' && G.s.combat.stage === 'declare' && isCreature(c))
    {
      items.push({ label: G.s.combat.attackers.includes(c.iid) ? 'Remove from attack' : 'Attack with this', fn: () => toggleAttacker(c.iid) });
      const pile = pileMates(c);
      if (pile.length > 1) {
        const atk = G.s.combat.attackers.includes(c.iid);
        items.push({ label: `${atk ? 'Remove all' : 'Attack with all'} ${pile.length}`, fn: () => pileAttack(c, true) });
        items.push({ label: `${atk ? 'Remove' : 'Attack with'} some…`, fn: () => pileAttack(c, false) });
      }
    }
    items.push('-');
  }
  // Oft-Nabbed Goat: "Only your opponents may activate this ability"
  if (c.zone === 'battlefield' && !mine && G.settings.arenaMode) {
    for (const ab of activatedAbilities(c)) {
      if (!/Only your opponents may activate this ability/i.test(ab.raw || ab.text || '')) continue;
      const lab = `${ab.costText || ab.mana || ''}: ${(ab.text || '').replace(/\s*Only your opponents may activate this ability[^.]*\./i, '')}`;
      items.push({ label: `<span class="ab">${esc(lab.length > 70 ? lab.slice(0, 68) + '…' : lab)}</span>`, fn: () => activate(c, ab) });
    }
  }
  if ((mine || c.mayPlay === 'p' || c.mayPlayFree === 'p' || c.mayCastFromGy === 'p' || linkedOk('p', c)) && (['hand', 'command', 'graveyard', 'exile'].includes(c.zone) || (c.zone === 'library' && isLibraryTop('p', c))) && G.settings.arenaMode) {
    const lands = landsFrom('p', c) ? landOptions('p', c) : [];
    for (const l of lands) items.push({ label: esc(l.label), fn: () => castByPlayer(c.iid, { option: { ...l, land: true } }) });
    for (const o of castOptions('p', c)) items.push({ label: `${esc(o.label)}${o.cost && !/\{/.test(o.label) ? ' ' + manaSymbols(displayCost('p', c, o)) : ''}`, fn: () => castByPlayer(c.iid, { option: o }) });
    for (const ab of zoneAbilities(c)) items.push({ label: `<span class="ab">${esc(ab.label)}</span>`, fn: () => zoneAbility(c, ab) });
    if (c.zone === 'command' && c.isCompanion) items.push({ label: 'Put companion into your hand ({3})', fn: () => specialAction((env) => companionToHand('p', c, env)) });
    if (items.length > 1) items.push('-');
  }
  if (c.zone === 'hand' && mine) {
    if (!G.settings.arenaMode) items.push({ label: isLand(c) ? 'Play land' : isPermanentCard(d) ? 'Cast' : 'Cast (to graveyard)', fn: () => castByPlayer(c.iid) });
    if (G.settings.arenaMode && !isLand(c))
      items.push({ label: isPermanentCard(d) ? 'Put onto battlefield (no cost, no effects)' : 'Cast without effects (to graveyard)', fn: () => playFromHand(c.iid, { free: true }) });
    if (isPermanentCard(d)) items.push({ label: 'Put onto battlefield tapped', fn: () => playFromHand(c.iid, { tapped: true }) });
    items.push({ label: 'Put onto battlefield face down', fn: () => playFromHand(c.iid, { faceDown: true }) });
    items.push({ label: 'Reveal to the log', fn: () => act(() => log('p', `You reveal ${nameTag(c)}.`)) });
    items.push('-');
  }
  if (c.zone === 'command' && mine) {
    if (!G.settings.arenaMode && c.isCommander) items.push({ label: `Cast commander (tax +${commanderTax('p', c.iid)})`, fn: () => castByPlayer(c.iid) });
    if (G.settings.arenaMode) items.push({ label: 'Put onto battlefield (no cost)', fn: () => playFromHand(c.iid, { free: true }) });
    items.push('-');
  }
  if (mine) {
    const z = c.zone;
    if (z !== 'hand') items.push({ label: 'To hand', key: 'H', fn: () => sendTo(c.iid, 'hand') });
    if (z !== 'battlefield' && z !== 'hand' && z !== 'command')
      items.push({ label: 'Onto battlefield', fn: () => act(() => { toBattlefield(c.iid, 'p'); log('p', `${nameTag(c)} enters the battlefield.`); }) });
    if (z !== 'graveyard') items.push({ label: z === 'hand' ? 'Discard' : 'To graveyard', key: 'G', fn: () => sendTo(c.iid, 'graveyard') });
    if (z !== 'exile') items.push({ label: 'Exile', key: 'X', fn: () => sendTo(c.iid, 'exile') });
    items.push({ label: 'Top of library', fn: () => sendTo(c.iid, 'library') });
    items.push({ label: 'Bottom of library', key: 'B', fn: () => sendTo(c.iid, 'library', { to: 'bottom' }) });
    if (c.isCommander && z !== 'command') items.push({ label: 'Command zone', fn: () => sendTo(c.iid, 'command') });
  } else if (c.zone === 'battlefield') {
    // Your spells and effects against the AI's permanents
    items.push({ head: 'Apply your effect' });
    items.push({ label: 'Destroy', fn: () => kill(c, 'graveyard', 'destroy') });
    items.push({ label: 'Exile', fn: () => kill(c, 'exile', 'exile') });
    items.push({ label: "Return to owner's hand", fn: () => kill(c, 'hand', 'bounce') });
    items.push({ label: 'Put on top of its library', fn: () => kill(c, 'library', 'tuck') });
    items.push({ label: 'Put on bottom of its library', fn: () => kill(c, 'library', 'tuck', { to: 'bottom' }) });
    if (isCreature(c)) {
      items.push({
        label: 'Deal damage…',
        fn: async () => {
          const n = await askNumber(`Damage to ${cardName(c)}`, 3, { min: 0 });
          if (n) act(() => {
            c.damage += n;
            log('p', `You deal ${n} damage to ${nameTag(c)}.`);
          });
        },
      });
    }
    items.push({ label: c.tapped ? 'Untap' : 'Tap', fn: () => toggleTap(c.iid) });
    items.push(...counterItems(c));
    items.push({
      label: 'Gain control',
      fn: () => act(() => {
        move(c.iid, 'battlefield', { controller: 'p', ...freeSpot(c) });
        log('p', `You gain control of ${nameTag(c)}.`);
      }),
    });
  } else {
    // AI graveyard/exile cards
    items.push({ label: 'Exile it', fn: () => sendTo(c.iid, 'exile') });
    items.push({
      label: 'Put onto battlefield under your control',
      fn: () => act(() => {
        toBattlefield(c.iid, 'p');
        card(c.iid).controller = 'p';
        log('p', `You put ${nameTag(c)} onto the battlefield under your control.`);
      }),
    });
  }
  items.push('-', { label: 'Report a problem with this card', fn: () => openProblem(c.iid, { openDialog, closeDialog, toast }) });
  openMenu(x, y, items);
}

// Find: pulse the cards on the table that match
function flashCards(ids) {
  const els = ids.map((i) => document.querySelector(`.card[data-iid="${i}"]`)).filter(Boolean);
  if (!els.length) return toast('It’s on the table, but in a pile or another window.');
  els[0].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  for (const el of els) { el.classList.remove('found'); void el.offsetWidth; el.classList.add('found'); setTimeout(() => el.classList.remove('found'), 3200); }
}
function findDialog() {
  if (!G.s) return;
  openFind({ openDialog, closeDialog, flash: flashCards, openPile: (pid, zone, ids) => { const dlg = zoneViewer(pid, zone); for (const i of ids) { const el = dlg.querySelector(`.zv-item[data-iid="${i}"] .card`); if (el) el.classList.add('found'); } } });
}

function kill(c, zone, verb, opts = {}) {
  act(() => {
    const nm = nameTag(c);
    if (verb === 'destroy' && hasKw(c, 'indestructible')) {
      log('p', `${nm} is indestructible.`);
      return;
    }
    move(c.iid, zone, opts);
    log('p', `You ${verb === 'bounce' ? 'return' : verb === 'tuck' ? 'tuck' : verb} the AI's ${nm}${verb === 'bounce' ? ' to its hand' : ''}.`);
  });
}

// Right-click on the mat: the things you'd reach for at a real table
function menuForMat(x, y) {
  const make = (label) => () => act(() => {
    createToken(genericTokenDef(0, 0, label), 'p', 1);
    log('p', `You create a ${label} token.`);
  });
  const roll = (sides) => () => act(() => {
    const r = 1 + Math.floor(Math.random() * sides);
    log('p', `You roll a d${sides}: <b>${r}</b>.`);
    toast(`d${sides}: ${r}`);
  });
  openMenu(x, y, [
    { head: 'Quick actions' },
    { label: 'Create a Treasure', fn: make('Treasure') },
    { label: 'Create a Clue', fn: make('Clue') },
    { label: 'Create a Food', fn: make('Food') },
    { label: 'Create a token…', key: 'C', fn: () => tokenDialog() },
    '-',
    { label: 'Draw a card', key: 'D', fn: () => act(() => draw('p', 1)) },
    { label: 'Untap all', key: 'U', fn: () => $('#btn-untap').click() },
    { label: 'Search your library…', key: 'L', fn: () => searchLibrary() },
    { label: 'Shuffle your library', key: 'S', fn: () => act(() => { shuffle('p'); log('p', 'You shuffle your library.'); toast('Library shuffled'); }) },
    { label: 'Mill a card', fn: () => act(() => mill('p', 1)) },
    '-',
    { label: 'Venture into the dungeon', fn: () => actAsync(() => venture('p', playerEnv())) },
    { label: G.s.initiative === 'p' ? 'Take the initiative (you have it)' : 'Take the initiative', fn: () => actAsync(() => takeInitiative('p', playerEnv())) },
    { label: G.s.monarch === 'p' ? 'Become the monarch (you are)' : 'Become the monarch', fn: () => act(() => { if (G.s.monarch !== 'p') queueEvent({ type: 'becameMonarch', pid: 'p' }); G.s.monarch = 'p'; log('p', 'You become the monarch.'); }) },
    '-',
    { label: 'Gain 1 life', fn: () => act(() => { setLife('p', G.s.players.p.life + 1); log('p', 'You gain 1 life.'); }) },
    { label: 'Lose 1 life', fn: () => act(() => { setLife('p', G.s.players.p.life - 1); log('p', 'You lose 1 life.'); }) },
    { label: 'Roll a d6', fn: roll(6) },
    { label: 'Roll a d20', fn: roll(20) },
    { label: 'Flip a coin', fn: () => act(() => { const h = Math.random() < 0.5; log('p', `You flip a coin: <b>${h ? 'heads' : 'tails'}</b>.`); toast(h ? 'Heads' : 'Tails'); }) },
  ]);
}

function menuForPile(pid, zone, x, y) {
  if (pid !== 'p') {
    return openMenu(x, y, [
      { head: `AI ${zone}` },
      { label: 'View', fn: () => zoneViewer(pid, zone) },
      ...(zone === 'library'
        ? [{ label: 'Mill (your effect)…', fn: async () => { const n = await askNumber('Mill how many?', 3, { min: 1 }); if (n) act(() => mill('ai', n)); } }]
        : []),
    ]);
  }
  if (zone === 'library') {
    return openMenu(x, y, [
      { head: 'Library' },
      { label: 'Draw', key: 'D', fn: () => act(() => draw('p', 1)) },
      { label: 'Draw X…', fn: async () => { const n = await askNumber('Draw how many?', 2, { min: 1 }); if (n) act(() => draw('p', n)); } },
      { label: 'Shuffle', key: 'S', fn: () => act(() => { shuffle('p'); log('p', 'You shuffle your library.'); }) },
      { label: 'Scry X…', fn: async () => { const n = await askNumber('Scry how many?', 1, { min: 1 }); if (n) scryDialog(n); } },
      { label: 'Surveil X…', fn: async () => { const n = await askNumber('Surveil how many?', 1, { min: 1 }); if (n) scryDialog(n, 'surveil'); } },
      { label: 'Mill X…', fn: async () => { const n = await askNumber('Mill how many?', 1, { min: 1 }); if (n) act(() => mill('p', n)); } },
      { label: 'Look at top X…', fn: async () => { const n = await askNumber('Look at how many?', 3, { min: 1 }); if (n) zoneViewer('p', 'library', { ids: libTop('p', n), title: `Top ${n} of your library` }); } },
      { label: 'Exile top card', fn: () => { const t = libTop('p', 1)[0]; if (t) sendTo(t, 'exile'); } },
      { label: 'Exile top card face down', fn: () => { const t = libTop('p', 1)[0]; if (t) act(() => { move(t, 'exile', { faceDown: true }); log('p', 'You exile the top card of your library face down.'); }); } },
      { label: 'Reveal top card', fn: () => { const t = libTop('p', 1)[0]; if (t) act(() => log('p', `You reveal ${nameTag(card(t))} from the top of your library.`)); } },
      { label: 'Search library', key: 'L', fn: searchLibrary },
    ]);
  }
  if (zone === 'graveyard' || zone === 'exile') {
    return openMenu(x, y, [
      { head: zone === 'graveyard' ? 'Graveyard' : 'Exile' },
      { label: 'View', fn: () => zoneViewer('p', zone) },
      ...(zone === 'graveyard'
        ? [{ label: 'Exile entire graveyard', fn: () => act(() => { [...zoneOf('p', 'graveyard')].forEach((i) => move(i, 'exile')); log('p', 'You exile your graveyard.'); }) },
           { label: 'Shuffle graveyard into library', fn: () => act(() => { [...zoneOf('p', 'graveyard')].forEach((i) => move(i, 'library')); shuffle('p'); log('p', 'You shuffle your graveyard into your library.'); }) }]
        : []),
    ]);
  }
}

// ------------------------------------------------------------ drag and drop
let drag = null;

function dropStale() {
  if (drag) {
    const d = drag;
    drag = null;
    if (d.el) {
      d.el.classList.remove('dragging');
      d.el.ownerDocument.body.classList.remove('is-dragging');
    }
  }
  for (const doc of [document, ...[...popouts.values()].map((p) => p && p.doc).filter(Boolean)]) doc.querySelectorAll('.card.ghost').forEach((g) => g.remove());
  $$('.drop-hot').forEach((x) => x.classList.remove('drop-hot'));
}

function onPointerDown(e) {
  if (drag) dropStale();
  if (e.button !== 0 || currentPrompt()) return;
  const el = e.target.closest('.card[data-iid]');
  if (!el || el.closest('#dialog') || el.closest('#banner')) return;
  const c = card(el.dataset.iid);
  if (!c || !isMine(c)) return;
  if (!['battlefield', 'hand', 'command'].includes(c.zone)) return;
  if (el.closest('.pile-face') && !el.closest('.cz-slot')) return;
  const r = el.getBoundingClientRect();
  drag = { iid: c.iid, el, sx: e.clientX, sy: e.clientY, ox: Math.min(e.clientX - r.left, CARD_W / 2), oy: Math.min(e.clientY - r.top, CARD_H / 2), moved: false };
}

function onPointerMove(e) {
  if (!drag) return;
  const dx = e.clientX - drag.sx;
  const dy = e.clientY - drag.sy;
  if (!drag.moved && Math.hypot(dx, dy) < 6) return;
  if (!drag.moved) {
    drag.moved = true;
    const ghost = drag.el.cloneNode(true);
    ghost.classList.add('ghost');
    ghost.classList.remove('tapped');
    ghost.style.left = ghost.style.top = '';
    drag.el.ownerDocument.body.appendChild(ghost);
    drag.ghost = ghost;
    drag.el.classList.add('dragging');
    drag.el.ownerDocument.body.classList.add('is-dragging');
  }
  drag.ghost.style.transform = `translate(${e.clientX - drag.ox}px, ${e.clientY - drag.oy}px)`;
  const tgt = dropTarget(e.clientX, e.clientY);
  $$('.drop-hot').forEach((x) => x !== tgt && x.classList.remove('drop-hot'));
  if (tgt) tgt.classList.add('drop-hot');
}

function dropTarget(x, y) {
  if (drag && drag.ghost) drag.ghost.style.display = 'none';
  const el = ((drag && drag.el && drag.el.ownerDocument) || document).elementFromPoint(x, y);
  if (drag && drag.ghost) drag.ghost.style.display = '';
  return el ? el.closest('[data-drop]') : null;
}

function onPointerUp(e) {
  if (!drag) return;
  const d = drag;
  drag = null;
  d.el.ownerDocument.body.classList.remove('is-dragging');
  if (!d.moved) {
    d.el.classList.remove('dragging');
    return onCardClick(d.iid, e);
  }
  d.ghost.remove();
  d.el.classList.remove('dragging');
  $$('.drop-hot').forEach((x) => x.classList.remove('drop-hot'));
  const tgt = dropTarget(e.clientX, e.clientY);
  if (!tgt) return render();
  const zone = tgt.dataset.drop;
  const c = card(d.iid);
  if (zone === 'battlefield') {
    const field = $('#my-field');
    const fr = field.getBoundingClientRect();
    const x = Math.max(18, Math.min(fr.width - CARD_W - 18, e.clientX - d.ox - fr.left + field.scrollLeft));
    const y = Math.max(0, e.clientY - d.oy - fr.top + field.scrollTop);
    if (c.zone === 'battlefield') {
      if (G.settings.boardLayout !== 'free') return render();
      act(() => {
        c.x = Math.round(x);
        c.y = Math.round(y);
      });
    } else castByPlayer(d.iid, { pos: { x: Math.round(x), y: Math.round(y) } });
    return;
  }
  if (zone === c.zone && zone !== 'library') return render();
  if (zone === 'library') return sendTo(d.iid, 'library', e.shiftKey ? { to: 'bottom' } : {});
  if (zone === 'command' && !c.isCommander) {
    toast('Only commanders go to the command zone.');
    return render();
  }
  sendTo(d.iid, zone);
}

function onCardClick(iid, e) {
  const c = card(iid);
  const s = G.s;
  if (c.zone === 'battlefield') {
    if (s.combat && s.combat.by === 'p' && s.combat.stage === 'declare' && isCreature(c)) return pileAttack(c, !!(e && e.shiftKey));
    if (s.combat && isAI(s.combat.by) && pendingBlocks) return blockClick(c);
    return toggleTap(iid);
  }
  if (c.zone === 'library') return act(() => draw('p', 1));
  void e;
}

function blockClick(c) {
  const cb = G.s.combat;
  if (c.controller === 'p') {
    if (!isCreature(c) || c.tapped) return toast('Pick an untapped creature to block with.');
    // clicking an assigned blocker removes it
    const on = Object.keys(cb.blocks).filter((k) => cb.blocks[k].includes(c.iid));
    // it can block more creatures than it does (Palace Guard, Brave the Sands): select it again to add another attacker
    if (on.length && on.length < blockCapacity(c) && cb.selected !== c.iid && on.length < cb.attackers.length) {
      cb.selected = c.iid;
      toast(`${cardName(c)} can block ${blockCapacity(c) >= 99 ? 'any number of creatures' : `${blockCapacity(c) - on.length} more`}: click another attacker, or click it again to take it off.`);
      return render();
    }
    if (on.length) {
      for (const k of on) cb.blocks[k] = cb.blocks[k].filter((b) => b !== c.iid);
      cb.selected = null;
      return render();
    }
    cb.selected = cb.selected === c.iid ? null : c.iid;
    return render();
  }
  if (cb.attackers.includes(c.iid)) {
    if (multiplayer() && targetPlayer((cb.targets || {})[c.iid] || 'p') !== 'p') return toast(`${cardName(c)} isn't attacking you, so you can't block it.`);
    if (!cb.selected) return toast('First click one of your creatures, then this attacker.');
    const b = card(cb.selected);
    if (!canBlock(b, c)) {
      toast(`${cardName(b)} can't block ${cardName(c)}.`);
      return;
    }
    if ((cb.blocks[c.iid] || []).includes(cb.selected)) { cb.selected = null; return render(); }
    if ((cb.blocks[c.iid] || []).length >= maxBlockers(c)) return toast(`${cardName(c)} can't be blocked by more than one creature.`);
    cb.blocks[c.iid] = [...(cb.blocks[c.iid] || []), cb.selected];
    cb.selected = null;
    render();
  }
}

function confirmBlocks() {
  const cb = G.s.combat;
  for (const [a, bs] of Object.entries(cb.blocks)) {
    if (bs.length && bs.length < minBlockers(card(a))) {
      toast(minBlockers(card(a)) === 2 ? `${cardName(card(a))} ${hasKw(card(a), 'menace') ? 'has menace — it ' : ''}needs two or more blockers.` : `${cardName(card(a))} needs ${minBlockers(card(a))} or more blockers.`);
      return;
    }
  }
  cb.selected = null;
  const r = pendingBlocks;
  pendingBlocks = null;
  if (r) r();
}

// ------------------------------------------------------------ events
// English card pictures arrive in the background after a deck loads: redraw when they do
imageHooks.changed = () => G.s && render();

export function bindEvents() {
  bindDoc = (document) => {
  // While choosing a target, clicks pick targets and nothing else.
  document.addEventListener(
    'click',
    (e) => {
      if (!currentPrompt()) return;
      // a popup (the "stolen" notice, a card zoom…) still works while you're choosing a target
      if (e.target.closest && e.target.closest('#dialog')) return;
      const b = e.target.closest('button');
      if (b && b.dataset.tgtPlayer) {
        e.stopPropagation();
        return finishTarget({ player: b.dataset.tgtPlayer });
      }
      if (b && b.dataset.act === 'tgt-skip') {
        e.stopPropagation();
        return finishTarget(null);
      }
      if (b && b.dataset.act === 'tgt-cancel') {
        e.stopPropagation();
        return cancelTarget();
      }
      const el = e.target.closest('.card[data-iid]');
      if (el && currentPrompt().req.candidates.includes(el.dataset.iid)) {
        e.stopPropagation();
        return finishTarget({ iid: el.dataset.iid });
      }
      const lifePanel = e.target.closest('#opp-panel .life, #my-panel .life, [data-seat-panel] .life');
      const players = currentPrompt().req.players || [];
      if (lifePanel) {
        const sp = lifePanel.closest('[data-seat-panel]');
        const pid = sp ? sp.dataset.seatPanel : lifePanel.closest('#opp-panel') ? 'ai' : 'p';
        if (players.includes(pid)) {
          e.stopPropagation();
          return finishTarget({ player: pid });
        }
      }
      if (!e.target.closest('#banner')) e.stopPropagation();
    },
    true
  );
  document.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('pointermove', onPointerMove);
  document.addEventListener('pointerup', onPointerUp);
  // never leave a drag ghost behind: the pointer can be released over a dialog, outside the window, or the drag cancelled
  window.addEventListener('pointerup', () => setTimeout(dropStale, 0), true);
  document.addEventListener('pointercancel', dropStale);
  window.addEventListener('blur', dropStale);

  document.addEventListener('click', (e) => {
    const dm = e.target.closest('.dg-map:not(.done)');
    if (dm && G.s) return dungeonDialog(dm.dataset.dungeon);
    const b = e.target.closest("[data-cmdzone]");
    if (!b || !G.s) return;
    const c = card(b.dataset.iid);
    if (!c || !c.cmdAsk) return;
    if (b.dataset.cmdzone === "yes") act(() => { move(c.iid, 'command', { noCommandZone: true }); log('p', `${nameTag(c)} returns to the command zone.`); });
    else act(() => { delete c.cmdAsk; });
  });

  document.addEventListener('dblclick', (e) => {
    const el = e.target.closest('.card[data-iid]');
    if (!el || el.closest('#dialog')) return;
    const c = card(el.dataset.iid);
    if (c && isMine(c) && (c.zone === 'hand' || c.zone === 'command')) castByPlayer(c.iid);
    else if (c && c.owner === 'ai' && c.zone === 'hand' && handControl('p', 'ai')) castByPlayer(c.iid);
    else if (c && c.zone === 'library' && el.closest('.top-ready') && c.owner === 'p' && isLibraryTop('p', c)) { const za = zoneAbilities(c); if (za.length === 1 && !castOptions('p', c).length) zoneAbility(c, za[0]); else castByPlayer(c.iid); }
    else if (c && c.zone === 'exile' && el.closest('.exile-ready') && (c.owner === 'p' || c.mayPlay === 'p' || c.mayPlayFree === 'p' || linkedOk('p', c))) castByPlayer(c.iid);
    else if (c && c.zone === 'graveyard' && el.closest('.gy-ready') && c.owner === 'p') {
      // one way to use it: do that; several (flashback and an ability…): show the menu
      const opts = castOptions('p', c);
      const abs = zoneAbilities(c);
      // Crucible of Worlds / Mole Man: a land is just played
      if (isLand(c) && landsFrom('p', c) && !opts.length && !abs.length) castByPlayer(c.iid);
      else if (opts.length === 1 && !abs.length) castByPlayer(c.iid, { option: opts[0] });
      else if (!opts.length && abs.length === 1) zoneAbility(c, abs[0]);
      else {
        menuDoc = el.ownerDocument;
        const r = el.getBoundingClientRect();
        menuForCard(c, r.right, r.top);
      }
    }
  });

  document.addEventListener('contextmenu', (e) => {
    if (!G.s || e.target.closest('input, textarea')) return;
    menuDoc = e.target.ownerDocument;
    const cardEl = e.target.closest('.card[data-iid]');
    const pileEl = e.target.closest('[data-pile]');
    if (cardEl && (!cardEl.closest('.pile-face') || cardEl.closest('.cz-slot'))) {
      e.preventDefault();
      const c = card(cardEl.dataset.iid);
      if (c) menuForCard(c, e.clientX, e.clientY);
      return;
    }
    if (pileEl) {
      e.preventDefault();
      const [pid, zone] = pileEl.dataset.pile.split(':');
      if (zone === 'command') return;
      menuForPile(pid, zone, e.clientX, e.clientY);
      return;
    }
    // anywhere else on the table (the mat, a player panel): quick actions
    if (G.s.phase === 'play' && !e.target.closest('#dialog, .dlg, #menu, #log, .log, a, button, select')) {
      e.preventDefault();
      menuForMat(e.clientX, e.clientY);
    }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#menu')) closeMenu();
    menuDoc = e.target.ownerDocument;
    const t = e.target;
    // blocking: after picking your creature, click the AI's attacker it blocks
    const oppCard = t.closest('#opp-field .card[data-iid], .seat-field .card[data-iid]');
    if (oppCard && G.s && G.s.combat && isAI(G.s.combat.by) && pendingBlocks) {
      const c = card(oppCard.dataset.iid);
      if (c) return blockClick(c);
    }
    if (t.closest('[data-close]') || (t.id === 'dialog' && !t.dataset.noclose)) return closeDialog();
    const zv = t.closest('.zv-item');
    if (zv) {
      const c = card(zv.dataset.iid);
      if (c) menuForCard(c, e.clientX, e.clientY);
      e.stopPropagation();
      return;
    }
    const ringEl = t.closest('[data-ring]');
    if (ringEl && G.s) return openRingDialog(ringEl.dataset.ring);
    const pileEl = t.closest('[data-pile]');
    if (pileEl && !t.closest('.cz-slot .card')) {
      const [pid, zone] = pileEl.dataset.pile.split(':');
      if (zone === 'library' && pid === 'p') return act(() => draw('p', 1));
      if (zone === 'command') return;
      return zoneViewer(pid, zone);
    }
    const b = t.closest('button');
    if (!b) return;
    if (b.dataset.dungeon) return dungeonDialog(b.dataset.dungeon);
    if (b.dataset.life) {
      const [pid, d] = b.dataset.life.split(':');
      const delta = +d * (e.shiftKey ? 5 : 1);
      return act(() => setLife(pid, G.s.players[pid].life + delta, false));
    }
    if (b.dataset.setlife) {
      const pid = b.dataset.setlife;
      return askNumber(`Set ${seatPoss(pid)} life`, G.s.players[pid].life).then((v) => {
        if (v !== null) act(() => setLife(pid, v));
      });
    }
    if (b.dataset.poison) {
      const [pid, d] = b.dataset.poison.split(':');
      return act(() => {
        const pl = G.s.players[pid];
        pl.poison = Math.max(0, pl.poison + +d);
        checkLoss(pid);
      });
    }
    if (b.dataset.cmd) {
      const [pid, iid, d] = b.dataset.cmd.split(':');
      return act(() => {
        const pl = G.s.players[pid];
        pl.cmdDmg[iid] = Math.max(0, (pl.cmdDmg[iid] || 0) + +d);
        checkLoss(pid);
      });
    }
    const a = b.dataset.act;
    if (!a) return;
    if (a === 'popout') return popOut(b.dataset.pid);
    if (a === 'popin') return popIn(b.dataset.pid);
    if (a === 'seatmenu') return seatMenu(b.dataset.pid, b);
    if (a === 'popall' || a === 'popinall') {
      const gm = document.getElementById('game-menu');
      if (gm) gm.hidden = true;
      if (a === 'popall') return popOut('pod');
      for (const [k] of [...popouts]) if (k.startsWith('win:')) popIn(k, false, true);
      for (const pid of seats().filter(isAI)) popIn('seat:' + pid, false, true);
      return render();
    }
    if (a === 'resolve' || a === 'counter') {
      const r = pendingRespond;
      pendingRespond = null;
      if (r) r(a);
      return;
    }
    if (a === 'attack') return confirmAttacks();
    if (a === 'all-at') {
      const cb = G.s.combat;
      for (const c of cardsIn('p', 'battlefield'))
        if (canAttack(c) && !cb.attackers.includes(c.iid)) cb.attackers.push(c.iid);
      if (!cb.attackers.length) return toast('Nothing can attack.');
      cb.presetTarget = b.dataset.pid;
      return confirmAttacks();
    }
    if (a === 'all-attack') {
      const cb = G.s.combat;
      for (const c of cardsIn('p', 'battlefield'))
        if (canAttack(c) && !cb.attackers.includes(c.iid)) cb.attackers.push(c.iid);
      return render();
    }
    if (a === 'skip-combat') {
      // goaded creatures can't just stay home
      const must = cardsIn('p', 'battlefield').filter((c) => mustAttack(c) && canAttack(c));
      if (must.length && !opponents('p').some((o) => cardsIn(o, 'battlefield').some(attackTaxOf))) return toast(`${must.map((c) => cardName(c)).join(', ')} must attack this combat${must.some((c) => c.goaded) ? ' (goaded)' : ''}.`);
      G.s.combat = null;
      G.s.step = 'main2';
      return render();
    }
    if (a === 'strike') { const c = card(b.dataset.iid), w = c && strikeWays(c)[+b.dataset.k]; return w ? w.run() : render(); }
    if (a === 'damage') return act(() => resolvePlayerCombat());
    if (a === 'blocks') return confirmBlocks();
    if (a === 'combat-go') return endCombatWindow();
    if (a === 'shuffle-close') {
      act(() => {
        shuffle('p');
        log('p', 'You shuffle your library.');
      });
      return closeDialog(true);
    }
    if (a === 'watch') {
      // pods: you're out; the AIs play the game out (the next winner ends it)
      G.s.winner = null;
      G.s.spectating = true;
      render();
      if (!run.aiBusy) beginTurn(nextSeat(G.s.active));
      return;
    }
    if (a === 'continue') {
      G.s.continueAfterWin = true;
      render();
      if (isAI(G.s.active) && !run.aiBusy) beginTurn('p');
      return;
    }
    if (a === 'report') return openReport();
    if (a === 'find') return findDialog();
    if (a === 'problem') return openProblem(null, { openDialog, closeDialog, toast });
    if (a === 'rematch' || a === 'newdecks') return window.dispatchEvent(new CustomEvent('edh:' + a));
  });

  // hover preview
  document.addEventListener('mouseover', onHover);
  document.addEventListener('mouseout', onHoverOut);
  document.addEventListener('keydown', onKey);
  };
  bindDoc(document);
  onChange(() => {
    render();
    refreshViewer();
  });

  $('#btn-next').addEventListener('click', () => {
    if (G.s.step === 'combat' && G.s.combat && G.s.combat.stage === 'damage') return act(() => resolvePlayerCombat());
    snapshot();
    playerNextStep();
  });
  $('#btn-end').addEventListener('click', () => {
    snapshot();
    playerEndTurn();
  });
  // switch between stopping at every step and fast-forwarding to your main phase
  $('#btn-steps').addEventListener('click', async () => {
    G.settings.everyStep = G.settings.everyStep === false;
    try {
      const k = 'edhpt:settings';
      const v = JSON.parse(localStorage.getItem(k) || '{}');
      v.everyStep = G.settings.everyStep;
      localStorage.setItem(k, JSON.stringify(v));
    } catch (e) { /* storage unavailable */ }
    toast(G.settings.everyStep ? 'Every step: your turn stops in untap, upkeep and draw.' : 'Fast: your turn goes straight to your main phase.');
    render();
    // switched to fast in the middle of your beginning phase: go on to the main phase
    if (!G.settings.everyStep && G.s && G.s.active === 'p' && !run.aiBusy && ['untap', 'upkeep', 'draw'].includes(G.s.step)) {
      snapshot();
      await playerNextStep();
    }
  });
  $('#btn-undo').addEventListener('click', () => !run.aiBusy && undo());
  $('#btn-redo').addEventListener('click', () => !run.aiBusy && redo());
  $('#btn-untap').addEventListener('click', () => act(() => { untapAll('p'); log('p', 'You untap everything.'); }));
  $('#btn-token').addEventListener('click', tokenDialog);
  $('#btn-tidy').addEventListener('click', tidy);
  $('#btn-help').addEventListener('click', helpDialog);
  $('#btn-find').addEventListener('click', findDialog);
  $('#byhand').addEventListener('click', (e) => todoClick(e, { openDialog, closeDialog, toast }));
  $('#btn-reveal').addEventListener('click', (e) => {
    revealAiHand = !revealAiHand;
    e.currentTarget.setAttribute('aria-pressed', revealAiHand);
    render();
  });

  // Only the reader's own scrolling decides whether the log stops following new entries.
  const logEl = $('#log');
  const userScrolled = () =>
    setTimeout(() => (logScrolledUp = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight > 30), 60);
  logEl.addEventListener('wheel', userScrolled, { passive: true });
  logEl.addEventListener('touchmove', userScrolled, { passive: true });
  logEl.addEventListener('pointerup', userScrolled);

  window.addEventListener('resize', () => G.s && render());
}

// cards attached to a permanent (Auras, Equipment, Fortifications) — found each render, cached per render pass
function attachmentsOf(iid) {
  if (!G.s) return [];
  // while drawing, index every attachment once instead of scanning all cards for each card
  if (readCache.on) {
    if (!readCache.attached) {
      readCache.attached = new Map();
      for (const a of Object.values(G.s.cards)) if (a.attachedTo && a.zone === 'battlefield') { if (!readCache.attached.has(a.attachedTo)) readCache.attached.set(a.attachedTo, []); readCache.attached.get(a.attachedTo).push(a); }
    }
    return readCache.attached.get(iid) || [];
  }
  return Object.values(G.s.cards).filter((a) => a.attachedTo === iid && a.zone === 'battlefield');
}
// hovering an Aura / Equipment lights up what it's attached to (and the other way round)
function attachHighlight(c, doc) {
  for (const d of [document, ...popDocs()]) d.querySelectorAll('.card.att-hl').forEach((x) => x.classList.remove('att-hl'));
  if (!c || c.zone !== 'battlefield') return;
  const ids = [...(c.attachedTo ? [c.attachedTo] : []), ...attachmentsOf(c.iid).map((a) => a.iid)];
  for (const d of [document, ...popDocs()]) for (const id of ids) d.querySelectorAll(`.field .card[data-iid="${id}"]`).forEach((x) => x.classList.add('att-hl'));
  void doc;
}
// Opening-hand screens (keep / mulligan, and choosing cards to bottom): a big copy of the card you're pointing at, above the dialog
// a card shown inside a dialog (opening hand, searching your library, picking from a graveyard…), or its tile's label
function dlgCardEl(t) {
  if (!t || !t.closest) return null;
  const m = t.closest('.mull-card[data-iid]') || t.closest('#dialog .card[data-iid]:not(.facedown)');
  if (m) return m;
  const tileEl = t.closest('#dialog .zv-item');
  return tileEl ? tileEl.querySelector('.card[data-iid]:not(.facedown)') : null;
}
function mullZoom(e, show) {
  const doc = e.target.ownerDocument || document;
  let z = doc.getElementById('mull-zoom');
  const el = show && dlgCardEl(e.target);
  if (!el) { if (z) z.hidden = true; return; }
  const c = card(el.dataset.iid);
  if (!c || hiddenFromMe(c)) return;
  const f = DB[c.def].faces[c.face || 0] || DB[c.def].faces[0];
  const src = f.imgLarge || f.img;
  if (!src) return;
  if (!z) { z = doc.createElement('div'); z.id = 'mull-zoom'; doc.body.appendChild(z); }
  if (z.dataset.iid !== c.iid) { z.innerHTML = `<img src="${src}" alt="${esc(f.name)}" onerror="cardImgError(this)">`; z.dataset.iid = c.iid; }
  z.hidden = false;
  // beside the card: to its right if there's room, otherwise to its left
  const r = el.getBoundingClientRect();
  const w = Math.min(320, Math.max(220, (doc.defaultView || window).innerWidth * 0.24));
  const vw = (doc.defaultView || window).innerWidth, vh = (doc.defaultView || window).innerHeight;
  const h = w * 1.395;
  let left = r.right + 12;
  if (left + w > vw - 8) left = Math.max(8, r.left - w - 12);
  const top = Math.min(Math.max(8, r.top + r.height / 2 - h / 2), vh - h - 8);
  z.style.width = w + 'px';
  z.style.left = left + 'px';
  z.style.top = top + 'px';
}
function onHover(e) {
    mullZoom(e, true);
    const el = e.target.closest('.card[data-iid], .cn[data-def], .mull-card[data-iid]');
    if (!el) return;
    if (el.dataset.iid) {
      const c = card(el.dataset.iid);
      if (!c) return;
      if (hoverIid !== c.iid) attachHighlight(c);
      hoverIid = c.iid;
      if (c.owner === 'ai' && c.zone === 'hand' && !revealAiHand) return;
      if (c.zone === 'library' && !el.closest('#dialog') && !el.closest('.top-ready')) return; // the top card you may look at (Bolas's Citadel, Future Sight) does preview
      if (hiddenFromMe(c)) return;
      setPreview(c.iid, null);
    } else setPreview(null, el.dataset.def, +el.dataset.face || 0);
}
function onHoverOut(e) {
    if (dlgCardEl(e.target) && !dlgCardEl(e.relatedTarget)) mullZoom(e, false);
    const el = e.target.closest('.card[data-iid]');
    if (el && hoverIid === el.dataset.iid && !el.contains(e.relatedTarget)) {
      hoverIid = null;
      attachHighlight(null);
    }
  }

// ------------------------------------------------------------ pop-out boards (second screen)
let bindDoc = () => {};
// A pop-out window with an empty board in it (null if the window couldn't open)
function openBoardWindow(key, title) {
  const w = window.open('', 'edh-board-' + key.replace(':', '-'), 'width=1200,height=720');
  if (!w || !w.document) {
    toast('Couldn\'t open a new window. In the desktop app this needs version 1.1 or newer — download the latest installer from the Releases page.');
    return null;
  }
  const doc = w.document;
  doc.open();
  doc.write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>EDH Playtester — ${esc(title)}</title>
    <link rel="stylesheet" href="${location.origin}/css/style.css"></head>
    <body class="popout-body"><div class="board popout-board"></div><div id="menu" class="pop" hidden></div></body></html>`);
  doc.close();
  themeDoc(doc);
  return { w, doc, holder: doc.querySelector('.popout-board') };
}
// pid: 'ai' (1v1 board), 'p' (your board), 'pod' (every opponent still in the main window, in one window)
// or 'seat:ai2' (one opponent in its own window)
function popOut(pid) {
  if (popouts.has(pid)) return;
  if (pid === 'pod' || pid.startsWith('seat:')) return popOutSeats(pid);
  const name = pid === 'ai' ? 'AI' : 'Your';
  const win = openBoardWindow(pid, `${name} board`);
  if (!win) return;
  const { w, doc, holder } = win;
  const ids = pid === 'ai' ? ['#opp-panel', '#opp-field'] : ['#my-panel', '#my-field'];
  const ph = document.createElement('div');
  ph.className = 'pop-ph';
  ph.id = 'pop-ph-' + pid;
  ph.innerHTML = `<span>${pid === 'ai' ? "The AI's board is" : 'Your board is'} in its own window.</span><button class="popout-btn" data-act="popin" data-pid="${pid}">⇲ Bring it back</button>`;
  document.querySelector(ids[ids.length - 1]).before(ph);
  for (const sel of ids) holder.appendChild(doc.adoptNode(document.querySelector(sel)));
  popouts.set(pid, { win: w, doc, ids });
  bindDoc(doc);
  w.addEventListener('resize', () => G.s && render());
  w.addEventListener('pagehide', () => popIn(pid, true));
  render();
}
// Opponent windows: any opponents can share a window. Each one is a popouts entry 'win:N' whose page holds a
// .pod-grid.pod-win with the seats in it.
let seatWinCount = 0;
const seatWindows = () => [...popouts].filter(([k]) => k.startsWith('win:'));
const seatsIn = (doc) => [...doc.querySelectorAll('.seat')].map((el) => el.dataset.seat);
function retitle(doc) {
  const names = seatsIn(doc).map((k) => seatName(k));
  doc.title = `EDH Playtester — ${names.join(' & ') || 'Opponents'}`;
}
// close windows that have no seats left
function closeEmptySeatWindows() {
  for (const [k, pop] of seatWindows()) {
    if (pop.doc.querySelector('.seat')) { retitle(pop.doc); continue; }
    popouts.delete(k);
    try { pop.win.close(); } catch (e) { void e; }
  }
}
// move a seat to 'main', to 'new' (a window of its own) or into the window with key `to`
function moveSeat(pid, to) {
  const el = seatEl(pid);
  if (!el || !G.s) return;
  if (to === 'new') return newSeatWindow([pid]);
  const dest = to === 'main' ? document.getElementById('pod-opps') : popouts.get(to) && popouts.get(to).doc.querySelector('.pod-grid.pod-win');
  if (!dest) return;
  dest.appendChild(dest.ownerDocument.adoptNode(el));
  closeEmptySeatWindows();
  render();
}
function newSeatWindow(pids) {
  pids = pids.filter((k) => seatEl(k));
  if (!pids.length || !G.s) return;
  const key = 'win:' + ++seatWinCount;
  const win = openBoardWindow(key, pids.map((k) => seatName(k)).join(' & '));
  if (!win) return;
  const { w, doc, holder } = win;
  const grid = doc.createElement('section');
  grid.className = 'pod-grid pod-win';
  holder.appendChild(grid);
  for (const pid of pids) grid.appendChild(doc.adoptNode(seatEl(pid)));
  popouts.set(key, { win: w, doc, ids: [] });
  closeEmptySeatWindows();
  retitle(doc);
  bindDoc(doc);
  w.addEventListener('resize', () => G.s && render());
  w.addEventListener('pagehide', () => popIn(key, true));
  render();
}
function popOutSeats(key) {
  if (key === 'pod') return newSeatWindow(seats().filter((k) => isAI(k) && seatEl(k) && !seatInWindow(k)));
  return newSeatWindow([key.slice(5)]);
}
// the menu on an opponent's ⧉ button: own window, join another window, or back to the main window
function seatMenu(pid, btn) {
  const el = seatEl(pid);
  if (!el) return;
  const here = el.ownerDocument;
  const inWin = here !== document;
  const alone = inWin && seatsIn(here).length === 1;
  const items = [{ head: esc(seatName(pid)) }];
  if (!alone) items.push({ label: 'Own window', fn: () => moveSeat(pid, 'new') });
  for (const [k, pop] of seatWindows()) {
    if (pop.doc === here) continue;
    items.push({ label: `Join the window with ${esc(seatsIn(pop.doc).map((x) => seatName(x)).join(' & '))}`, fn: () => moveSeat(pid, k) });
  }
  if (inWin) items.push({ label: 'Back to the main window', fn: () => moveSeat(pid, 'main') });
  menuDoc = here;
  const r = btn.getBoundingClientRect();
  openMenu(r.left, r.bottom + 4, items);
}
function popIn(pid, closing, quiet) {
  // one seat: bring it back from whichever window it's in
  if (pid.startsWith('seat:')) {
    const el = seatEl(pid.slice(5));
    const wrap = document.getElementById('pod-opps');
    if (el && wrap && el.ownerDocument !== document) {
      wrap.appendChild(document.adoptNode(el));
      closeEmptySeatWindows();
    }
    if (!quiet) render();
    return;
  }
  const pop = popouts.get(pid);
  if (!pop) return;
  popouts.delete(pid);
  if (pid.startsWith('win:') || pop.ids.length === 0) {
    // a seats window: every seat in it goes back to the main window
    const wrap = document.getElementById('pod-opps');
    for (const el of [...pop.doc.querySelectorAll('.seat')]) if (wrap) wrap.appendChild(document.adoptNode(el));
  } else {
    const ph = document.getElementById('pop-ph-' + pid);
    for (const sel of pop.ids) {
      const el = pop.doc.querySelector(sel);
      if (el && ph) ph.before(document.adoptNode(el));
    }
    if (ph) ph.remove();
  }
  if (!closing) try { pop.win.close(); } catch (e) { void e; }
  if (!quiet) render();
}
window.addEventListener('beforeunload', () => popDocs().forEach((d) => d.defaultView.close()));

function tidy() {
  act(() => {
    const bf = cardsIn('p', 'battlefield');
    const W = $('#my-field').clientWidth;
    const H = $('#my-field').clientHeight;
    const step = CARD_W + 8;
    const perRow = Math.max(1, Math.floor((W - 44) / step));
    const groups = [
      bf.filter((c) => isCreature(c)),
      bf.filter((c) => !isCreature(c) && !isLand(c)),
    ];
    let y = 8;
    for (const g of groups) {
      g.forEach((c, k) => {
        c.x = 22 + (k % perRow) * step;
        c.y = y + Math.floor(k / perRow) * (CARD_H + 10);
      });
      if (g.length) y += Math.ceil(g.length / perRow) * (CARD_H + 10);
    }
    const lands = bf.filter((c) => isLand(c) && !isCreature(c));
    const lrows = Math.ceil(lands.length / perRow) || 1;
    const ly = Math.max(y, H - lrows * (CARD_H + 10));
    lands.forEach((c, k) => {
      c.x = 22 + (k % perRow) * step;
      c.y = ly + Math.floor(k / perRow) * (CARD_H + 10);
    });
  });
}

function onKey(e) {
  if (!G.s || G.s.phase !== 'play') return;
  if (e.target.closest && e.target.closest('input, textarea, select')) return;
  const k = e.key;
  if (k === 'Escape') {
    closeMenu();
    if (currentPrompt() && !dialogOpen()) return cancelTarget();
    return closeDialog();
  }
  if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') {
    e.preventDefault();
    if (run.aiBusy || casting) return;
    return e.shiftKey ? redo() : undo();
  }
  if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'y') {
    e.preventDefault();
    return !run.aiBusy && redo();
  }
  if ((k === '/' || ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'f')) && !dialogOpen() && !currentPrompt() && !casting) {
    e.preventDefault();
    return findDialog();
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (dialogOpen() || currentPrompt() || casting) return;
  const s = G.s;
  if (k === 'Enter' || k === ' ') {
    e.preventDefault();
    if (pendingRespond && !s.pstack) {
      const r = pendingRespond;
      pendingRespond = null;
      return r('resolve');
    }
    if (pendingBlocks) return confirmBlocks();
    if (pendingCombat) return endCombatWindow();
    if (s.active === 'p' && !run.aiBusy) {
      if (e.shiftKey) return $('#btn-end').click();
      return $('#btn-next').click();
    }
    return;
  }
  const hc = hoverIid ? card(hoverIid) : null;
  const lk = k.toLowerCase();
  if (hc && isMine(hc)) {
    if (lk === 't' && hc.zone === 'battlefield') return toggleTap(hc.iid);
    if (lk === 'g') return sendTo(hc.iid, 'graveyard');
    if (lk === 'x') return sendTo(hc.iid, 'exile');
    if (lk === 'h') return sendTo(hc.iid, 'hand');
    if (lk === 'b') return sendTo(hc.iid, 'library', { to: 'bottom' });
    if (lk === 'f' && hc.zone === 'battlefield')
      return act(() => (hc.faceDown ? (hc.faceDown = false) : (hc.face = hc.face ? 0 : DB[hc.def].faces.length > 1 ? 1 : 0)));
    if ((k === '=' || k === '+') && hc.zone === 'battlefield') return act(() => (hc.counters['+1/+1'] = (hc.counters['+1/+1'] || 0) + 1));
    if ((k === '-' || k === '_') && hc.zone === 'battlefield')
      return act(() => {
        hc.counters['+1/+1'] = Math.max(0, (hc.counters['+1/+1'] || 0) - 1);
        if (!hc.counters['+1/+1']) delete hc.counters['+1/+1'];
      });
  }
  if (lk === 'd') return act(() => draw('p', 1));
  if (lk === 'u') return $('#btn-untap').click();
  if (lk === 's') return act(() => { shuffle('p'); log('p', 'You shuffle your library.'); toast('Library shuffled'); });
  if (lk === 'c') return e.preventDefault(), tokenDialog();
  if (lk === 'l') return e.preventDefault(), searchLibrary();
  if (k === '?') return e.preventDefault(), helpDialog();
}

export { refreshViewer, makeCard };

// Switch the look (settings): main window and every pop-out window
export function setTheme(t) {
  applyTheme(t, popDocs());
  render();
}
