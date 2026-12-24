// The AI as the real app runs it: T.choosers is a getter there (ui.js), and dialogs belong to a person. (1.3.451 froze here.)
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
T.loadPool();
const { S, TR, GM, AI, put } = T;
const G = () => S.G.s;
function asInTheApp() {
  T.fresh({ active: 'ai', library: 30 }); G().step = 'main1'; S.G.settings.aiThinking = 'smart';
  for (let i = 0; i < 5; i++) { put('Island'); put('Swamp'); }
  for (const n of ['Diregraf Ghoul', 'Undead Augur']) put(n);
  for (const n of ['Hill Giant', 'Serra Angel']) put(n, 'p');
  const own = AI.seatChoosers(AI.chooserFor('p')), asked = [];
  Object.defineProperty(TR.T, 'choosers', { configurable: true, get: () => own });
  const was = { confirm: TR.T.confirm, payMana: TR.T.payMana };
  TR.T.confirm = async () => { asked.push('confirm'); return true; };
  return { asked, done: () => { Object.defineProperty(TR.T, 'choosers', { configurable: true, writable: true, enumerable: true, value: own }); Object.assign(TR.T, was); S.G.settings.aiThinking = undefined; } };
}
test('the Smarter AI thinks ahead with the app\'s own hooks in place, and puts every one of them back', async () => {
  const app = asInTheApp(); let drew = 0; const listener = () => { drew++; if (S.G.simming) throw new Error('redrew the imagined board'); }; S.G.listeners.add(listener);
  try {
    const hooksWere = { ...GM.hooks }, get = Object.getOwnPropertyDescriptor(TR.T, 'choosers').get, pay = TR.T.payMana, cf = TR.T.castFree;
    for (const n of ['Hordewing Skaab', 'Diregraf Colossus', 'Cemetery Reaper', 'Zombie Apocalypse', 'Kindred Dominance']) put(n, 'ai', 'hand');
    await T.withTimeout(AI.asSeat ? AI.asSeat('ai', () => AI.aiMainPhase(GM.hooks)) : AI.aiMainPhase(GM.hooks), 20000); await T.settle();
    assert.ok(T.names('ai').some((n) => ['Hordewing Skaab', 'Diregraf Colossus', 'Cemetery Reaper'].includes(n)));
    assert.equal(Object.getOwnPropertyDescriptor(TR.T, 'choosers').get, get); assert.equal(TR.T.payMana, pay); assert.equal(TR.T.castFree, cf); assert.ok(!S.G.simming); assert.ok(S.G.listeners.has(listener));
    for (const k of Object.keys(hooksWere)) assert.equal(GM.hooks[k], hooksWere[k], k);
    assert.deepEqual(app.asked, []);
  } finally { S.G.listeners.delete(listener); app.done(); }
});
test('an error in the middle of an AI turn ends that part of the turn, not the game', async () => {
  T.fresh({ active: 'ai', library: 30 }); S.G.strict = false; const err = console.error; console.error = () => {}; const bt = G().turn;
  try {
    let first = true; const render = GM.hooks.render; GM.hooks.render = () => { if (first && G().step === 'main1' && G().active === 'ai' && T.names('ai').includes('Island')) { first = false; throw new Error('boom'); } };
    put('Island', 'ai', 'hand'); G().step = 'main1';
    await T.withTimeout(GM.runAiTurn('ai'), 20000); GM.hooks.render = render;
    assert.ok(!first); assert.equal(G().active, 'p'); assert.ok(G().turn > bt); assert.ok(T.logs().some((l) => /Something went wrong/.test(l)));
  } finally { S.G.strict = true; console.error = err; }
});
