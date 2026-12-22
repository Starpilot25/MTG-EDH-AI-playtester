// Find, the "Do by hand" tray and the problem report.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
const TT = await import('../../public/js/tabletools.js');
const { S } = T;

test('Find only shows what you may know', () => {
  T.fresh({ pod: 2, active: 'p' });
  T.put('Serra Angel', 'p', 'hand'); T.put('Serra Angel', 'p', 'library'); T.put('Serra Angel', 'ai', 'hand'); T.put('Serra Angel', 'ai', 'library'); T.put('Serra Angel', 'ai2'); T.put('Serra Angel', 'ai', 'graveyard');
  const fd = T.put('Serra Angel', 'ai'); fd.faceDown = true;
  const r = TT.findCards('serra');
  assert.deepEqual(r.map((x) => `${x.pid}:${x.zone}`).sort(), ['ai2:battlefield', 'ai:graveyard', 'p:hand', 'p:library']);
  assert.equal(TT.findCards('creature angel').length, 4); assert.equal(TT.findCards('  ').length, 0);
});
test('effects the game cannot finish land in the tray once', async () => {
  T.fresh({ pod: 2, active: 'p' }); const c = T.put('Grizzly Bears', 'p');
  for (let i = 0; i < 2; i++) S.log('p', `${S.nameTag(c)} triggers: draws 1; <i>by hand: Sing a song.</i>`);
  assert.equal(S.G.s.todo.length, 1); S.log('p', 'Nothing special.'); assert.equal(S.G.s.todo.length, 1);
});
test('the report names the card, its text and what just happened', () => {
  T.fresh({ pod: 2, active: 'p' }); const c = T.put('Serra Angel', 'p'); S.log('p', `${S.nameTag(c)} attacks.`);
  const t = TT.problemText(c.iid, 'It had no vigilance.');
  for (const x of ['Card: Serra Angel', 'vigilance', 'What went wrong: It had no vigilance.', '> Serra Angel attacks.']) assert.ok(t.includes(x), x);
  const fd = T.put('Shivan Dragon', 'ai'); fd.faceDown = true; assert.ok(!TT.problemText(fd.iid).includes('Shivan'));
});
