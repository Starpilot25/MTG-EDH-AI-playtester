// Table politics in pods: whom the AI attacks, and whom it leaves alone
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
T.loadPool();
const { S, AI, put } = T;
const G = () => S.G.s;
const table = () => { T.fresh({ active: 'ai', pod: 3 }); G().turn = 20; G().step = 'main1'; };
const ready = (c) => { c.sick = false; c.enteredTurn = 1; return c; };
const target = () => AI.asSeat('ai', () => { G().bfv++; delete G().focus; const ids = AI.aiChooseAttackers(); return ids.length ? AI.aiAttackTargets(ids)[ids[0]] : null; });
const board = (p, names) => names.forEach((n) => { const c = ready(put(n, p)); c.tapped = true; });

test('someone runs away with the game: they are attacked, not the player with nothing', () => {
  table(); ready(put('Serra Angel')); put('Hill Giant'); board('ai3', ['Shivan Dragon', 'Shivan Dragon', 'Serra Angel', 'Serra Angel']); board('ai2', ['Hill Giant', 'Hill Giant']);
  assert.ok(AI.lead('ai', 'ai3') > 1.5); assert.ok(AI.lead('ai', 'p') < 0.65); assert.equal(target(), 'ai3');
});
test('no small pokes at a player far behind when the leader cannot be attacked, but a real hit or a kill still happens', () => {
  const set = (life) => { table(); ready(put('Grizzly Bears')); ready(put('Hill Giant')); G().players.p.life = life; for (const p of ['ai3']) for (const n of ['Shivan Dragon', 'Shivan Dragon', 'Serra Angel', 'Wall of Stone']) ready(put(n, p)); for (let i = 0; i < 3; i++) ready(put('Wall of Stone', 'ai2')); };
  set(40); assert.ok(AI.picksOn('ai', 'p', 3)); assert.ok(!AI.picksOn('ai', 'p', 10)); assert.notEqual(target(), 'p');
  set(2); assert.equal(target(), 'p');
});
test('an even table: nobody is off limits', () => { table(); put('Hill Giant'); put('Hill Giant', 'p'); put('Hill Giant', 'ai2'); put('Hill Giant', 'ai3'); for (const p of ['p', 'ai2', 'ai3']) assert.ok(!AI.picksOn('ai', p, 1)); });
test('1v1 is untouched', () => { T.fresh({ active: 'ai' }); put('Shivan Dragon', 'p'); assert.equal(AI.lead('ai', 'p'), 1); assert.ok(!AI.picksOn('ai', 'p', 1)); });
test('an AI says so when it goes after the leader, once', async () => {
  table(); G().phase = 'play'; for (const p of S.seats()) for (let i = 0; i < 9; i++) put('Forest', p, 'library'); ready(put('Serra Angel')); ready(put('Serra Angel')); put('Hill Giant'); board('p', ['Shivan Dragon', 'Shivan Dragon', 'Serra Angel', 'Serra Angel']); board('ai2', ['Hill Giant', 'Hill Giant']); G().bfv++;
  const n = () => T.logs().filter((l) => /goes after you: you have the strongest board/.test(l)).length;
  G().active = 'ai'; T.GM.hooks.priorityWindow = async (k) => { if (k === 'aiEndStep') G().winner = 'nobody'; }; await T.GM.runAiTurn('ai'); assert.equal(n(), 1); assert.ok(G().players.p.life < 40);
});
