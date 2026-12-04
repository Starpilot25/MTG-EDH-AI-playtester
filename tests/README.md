# Tests

The game's own engine (`public/js`) runs in Node here, with no browser and no app. Nothing in this folder ships to players.

| Command | What it does | Time |
| --- | --- | --- |
| `npm test` | Everything below: card tests, whole-pool check, AI games | ~70 s |
| `npm run test:cards` | Only the card tests | a few seconds |
| `npm run coverage` | How many cards in the pool the engine can read, and what it can't | ~55 s |
| `npm run coverage -- --write` | Same, and saves that as the new baseline | ~55 s |
| `node tests/pool/verify.mjs` | Resolves every flagged card for real and keeps only true gaps (saves `pool/real-gaps.json`) | ~80 s |
| `npm run sim -- 7 3 12` | AI-vs-AI games: seed 7, 3 games, 12 rounds; lists errors and "by hand" effects | ~10 s |

GitHub runs `npm test` on every push (the Tests workflow). A red mark there never blocks an update; it just means something broke.

## Layout

- `lib.mjs`: the test kit. `fresh()` sets up a game, `put(name, seat, zone)` places a card, `resolve(text, source)` runs rules text, `castFree(seat, card)` casts a card, `forceChoose(seat, fn)` decides a choice. Seats are `p` (the human seat), `ai`, `ai2`, `ai3`. All seats are played by the AI, so no test waits on a dialog.
- `data/pool.json.gz`: every Commander-legal paper card (32,651) from Scryfall in EDHREC popularity order, trimmed to the fields the engine reads (3.4 MB).
- `cards/*.test.mjs`: one check per card behaviour. Add one whenever a card is fixed.
- `pool/`: the whole-pool safety net. `coverage.mjs` checks every card; `baseline.json` is the saved result; `pool.test.mjs` fails if any card reads worse than the baseline. When a change makes cards read better, refresh the baseline with `npm run coverage -- --write` and commit it.
- `games/`: AI-vs-AI games that must finish without crashing or engine errors.

## Writing a card test

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib.mjs';

test('Kinnan: Sol Ring makes 3', () => {
  T.fresh({ active: 'p' });
  T.put('Kinnan, Bonder Prodigy', 'p');
  assert.equal(T.R.manaAbility(T.put('Sol Ring', 'p')).amount, 3);
});
```

Cards not in the pool: add them to `data/pool.json.gz` (same trimmed Scryfall fields).
