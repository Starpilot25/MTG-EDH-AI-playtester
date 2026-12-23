import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';
import { askTarget, currentPrompt, takePrompt, dropPrompts } from '../../public/js/prompts.js';
T.loadPool();
test('two target prompts at once: the second waits, and neither answer is lost', async () => {
  T.fresh({ active: 'ai' }); const a = T.put('Grizzly Bears', 'p'), b = T.put('Hill Giant', 'p');
  const one = new Promise((y, n) => askTarget({ prompt: 'Blood Artist', candidates: [], players: ['ai', 'p'] }, y, n));
  const two = new Promise((y, n) => askTarget({ prompt: 'mine', candidates: [a.iid, b.iid] }, y, n));
  const gone = new Promise((y, n) => askTarget({ prompt: 'gone', candidates: [a.iid] }, y, n));
  assert.equal(currentPrompt().req.prompt, 'Blood Artist'); takePrompt().resolve('x'); assert.equal(await one, 'x');
  assert.equal(currentPrompt().req.prompt, 'mine'); T.S.move(a.iid, 'graveyard'); takePrompt().resolve('y'); assert.equal(await two, 'y');
  assert.equal(currentPrompt(), null); assert.equal(await gone, null); dropPrompts();
});
