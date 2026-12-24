// Test kit: the game's own modules (public/js) running in Node, with card data from tests/data/pool.json.gz
// (every Commander-legal paper card, trimmed from Scryfall to the fields the engine reads).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
globalThis.localStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };
import * as S from '../public/js/state.js';
import * as D from '../public/js/data.js';
import * as E from '../public/js/effects.js';
import * as TR from '../public/js/triggers.js';
import * as C from '../public/js/cast.js';
import * as R from '../public/js/rules.js';
import * as AI from '../public/js/ai.js';
import * as GM from '../public/js/game.js';
import * as ST from '../public/js/statics.js';
export { S, D, E, TR, C, R, AI, GM, ST };
export const G = S.G;

// ---------------------------------------------------------------- card data
// Cards are read into the engine on first use (32,000 cards take a few seconds to read all at once).
const raw = {};
export const byName = new Proxy({}, { get: (_, n) => (typeof n === 'string' && raw[n] ? id(n) : undefined), has: (_, n) => !!raw[n] });
export let pool = [];
let loaded = false;
const ids = {};
export function loadPool() {
  if (loaded) return pool;
  pool = JSON.parse(gunzipSync(readFileSync(new URL('./data/pool.json.gz', import.meta.url))).toString('utf8'));
  for (const c of pool) {
    raw[c.name] = raw[c.name] || c;
    const front = c.name.split(' // ')[0];
    raw[front] = raw[front] || c;
  }
  loaded = true;
  return pool;
}
export function id(n) {
  loadPool();
  if (ids[n]) return ids[n];
  const c = raw[n];
  if (!c) throw new Error('no card data for: ' + n);
  const d = D.normalize(c);
  ids[n] = ids[c.name] = ids[c.name.split(' // ')[0]] = d.id;
  return d.id;
}

// ---------------------------------------------------------------- a board
// seats: 'p' (the human seat), 'ai', then 'ai2', 'ai3'… — pod = number of AI seats.
// Every seat is played by the AI's chooser, so tests never wait on a dialog.
const patched = [];
export function fresh({ pod = 1, active = 'ai', step = 'main1', library = 0 } = {}) {
  loadPool();
  G.strict = true; // an error in an AI's turn fails the test instead of being stepped over
  while (patched.length) { const [o, k, f] = patched.pop(); o[k] = f; } // undo forceChoose from the last test
  const deck = () => ({ name: 'test', commanders: [], cards: [] });
  S.newGame(deck(), ...Array.from({ length: pod }, deck));
  const s = G.s;
  s.phase = 'play'; s.turn = 3; s.active = active; s.first = active; s.step = step;
  for (const p of S.seats()) s.players[p].life = 40;
  const ch = AI.seatChoosers(AI.chooserFor('p'));
  TR.T.choosers = ch;
  TR.T.castFree = (pid, iid, o = {}) => C.castFree(pid, iid, env(pid), o);
  GM.hooks.playerChooser = ch.p;
  GM.hooks.envFor = (pid) => env(pid);
  TR.T.payMana = async (pid, cost, label, opts = {}) => { const p = await env(pid).pay(pid, cost, label, opts); if (!p) return false; C.applyPayment(pid, p); return true; };
  GM.hooks.render = () => {};
  GM.hooks.say = () => {};
  GM.hooks.wait = async () => {};
  GM.hooks.respond = async () => {};
  // libraries so nobody loses to an empty draw
  if (library) for (const p of S.seats()) for (let i = 0; i < library; i++) put('Island', p, 'library');
  return s;
}
export function env(me = 'ai', extra = {}) {
  return AI.aiEnv(GM.hooks, { me, castFree: TR.T.castFree, ...extra });
}
// a card in a zone; on the battlefield it can act at once (no summoning sickness)
export function put(name, pid = 'ai', zone = 'battlefield') {
  const iid = S.makeCard(id(name), pid, null);
  const c = S.card(iid);
  if (zone === 'battlefield') { S.toBattlefield(iid, pid); c.sick = false; }
  else { c.zone = zone; G.s.players[pid].zones[zone].push(iid); }
  return S.card(iid);
}
export const card = (c) => S.card(typeof c === 'object' ? c.iid : c);
export const names = (pid, zone = 'battlefield') => S.cardsIn(pid, zone).map((c) => S.cardName(c));
export const count = (pid, zone) => S.cardsIn(pid, zone).length;
export const life = (pid) => G.s.players[pid].life;
export const logs = (from = 0) => G.s.log.slice(from).map((l) => (typeof l === 'string' ? l : l.text || l.html || l.msg || JSON.stringify(l)).replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
export const logMark = () => G.s.log.length;
export async function settle(n = 6) { for (let i = 0; i < n; i++) await TR.settle(); }
// (the timer is cleared and unref'd, so a finished test file exits at once instead of waiting it out)
export function withTimeout(p, ms = 10000) {
  let h;
  const t = new Promise((_, r) => { h = setTimeout(() => r(new Error('timeout after ' + ms + 'ms')), ms); h.unref?.(); });
  return Promise.race([p, t]).finally(() => clearTimeout(h));
}

// resolve rules text as if `src` produced it; returns { did, byHand } (byHand = text the engine couldn't do)
export async function resolve(text, src, pid = src.controller, extra = {}) {
  const byHand = [];
  const e = env(pid, { unknownOut: byHand, ...extra });
  const did = await withTimeout(E.resolveEffects(text, src, e));
  await settle();
  return { did: (did || []).map((x) => String(x).replace(/<[^>]+>/g, '')), byHand, env: e };
}
// cast a card from hand for free and let everything settle
export async function castFree(pid, c) {
  await withTimeout(TR.T.castFree(pid, c.iid));
  await settle();
}
// force a seat's villainous-choice / generic choose answers: fn(req) → index or undefined (= the AI's own pick)
export function forceChoose(pid, fn) {
  const ch = TR.T.choosers[pid];
  const orig = ch.choose;
  patched.push([ch, 'choose', orig]);
  ch.choose = async (req) => { const k = fn(req); return k === undefined ? orig(req) : k; };
}
// card names that should never appear: the engine asking a person to "apply it by hand"
export const byHandLines = (from = 0) => logs(from).filter((l) => /by hand/.test(l));
