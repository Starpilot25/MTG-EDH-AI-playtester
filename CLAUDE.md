# EDH Playtester: notes for Claude

A Commander (EDH) playtester with AI opponents. Plain JavaScript ES modules, no framework and no build step. The desktop app updates itself from `main`, so **a push to main with a new version reaches every player**.

## Working rules
- Don't take shortcuts: implement a card's whole text, not the easy half.
- Card coverage and correct rules come first, then bugs, then new features.
- Show mockups before shipping a visual redesign.
- Ask before shipping. Patch notes are posted to Discord automatically, so they are public: plain language, for players.
- The Discord webhook is a GitHub secret. Never ask for it, print it or commit it. Keep personal details (emails, unreleased plans) out of commits and notes.
- `server.js`, `electron-main.js` and `updater.js` only reach players with a new installer. Everything in `public/` updates by itself. Say so when a change needs an installer.

## Run and test
```
npm install
npm run server                  # then open http://localhost:5173 (or: npm start for the desktop app)
npm run test:cards              # card tests, under a minute: run after every change
npm test                        # everything, about 4 minutes: run before shipping
npm run coverage -- --write     # refresh tests/pool/baseline.json before shipping (about 3 minutes)
npm run card "Mirage Mirror"    # print a card's text
node --no-warnings tools/dev/trace.mjs 0 50            # play the most popular cards and print what each did next to its text (start, count), or give card names
node --no-warnings tools/dev/handlers.mjs "destroy target creature"   # which code reads this sentence
node --no-warnings tools/dev/says-does.mjs 0/2         # compare what each card says with what it does (run 0/2 and 1/2, ~8 min), or give card names
node --no-warnings tools/dev/dead-lines.mjs 0/2         # ongoing text that changes nothing in play (0/2 and 1/2, hours for the whole pool), or give a card name; a third number skips ahead: 0/2 13400
node --no-warnings tools/dev/swallowed.mjs             # sentences "A and B" whose second half is dropped
node --no-warnings tools/dev/offers.mjs "Cut Down"      # what a card lets you choose on a mixed board, and what it then does
node --no-warnings tools/dev/ignored-words.mjs         # words in "target ..." that change nothing (30 seconds)
node --no-warnings tools/dev/ignored-endings.mjs       # sentence endings nobody reads (about 8 minutes)
node --no-warnings tests/games/soak.mjs 501 10 12 2    # random-deck AI games: seed, games, rounds, AI seats
node --no-warnings tests/pool/play-all.mjs 0/2         # play every card (run 0/2 and 1/2 side by side)
node --no-warnings tests/games/arena.mjs 77 12 casual  # AI vs AI on precons, to measure an AI change
node --no-warnings tests/games/politics.mjs 1000 40    # four-player AI games: who attacks whom (about 15 minutes)
node --no-warnings tests/games/rate-decks.mjs 1 20 casual "" "" 0/2 > r0.txt   # score every deck for "Match my deck" (0/2 and 1/2, about 2 hours), then:
node --no-warnings tools/dev/fit-strength.mjs r0.txt r1.txt --pull=120 --write   # writes public/js/ratings.js; do this after adding decks
node tests/games/in-app.cjs http://localhost:5173 4 smart 100 1 3   # whole games in the real app (needs playwright): run before shipping an AI or screen change
npm run ship "Title" "note 1" "note 2"                 # version bump, patch notes, manifest, commit, push
```

## Where things are (public/js)
- `effects.js`: turns rules text into actions. Very large: search it, don't read it whole.
  - `on(/regex/, fn, opts)` and `fx(/regex/, fn)` register sentence handlers. Text is lowercase, `~` is the card's name, "you may" is stripped. Later `fx` handlers win; returning `'pass'` hands the sentence to the next one.
  - `CARD_FX['Card Name']` is for one-off cards. `evalCond` reads "if …" conditions (null means it can't read it). `matchesFilter` / `matchesAny` / `legalTargets` decide what a phrase like "artifact or creature" allows.
  - `env.did` is what gets logged; `env.unknown` becomes the "by hand" note.
- `cast.js`: casting, costs, activated abilities. `rules.js`: characteristics, combat math, mana (`manaAbility`, `usableMana`). `statics.js`: continuous effects and counting. `triggers.js`: triggered abilities. `state.js`: zones, moves, state-based actions. `game.js`: turn structure.
- Ongoing rules text, one job per file. Each reads the card's own sentence, so cards that share a wording work alike:
  - `bans.js`: "can't", "only", skipped steps, extra costs. `rules(/regex/)` finds every line in play that matches (the line must also match `HINT`).
  - `replace.js`: "if … would … instead", prevention, doubling. `combatcost.js` / `blockrules.js`: who may attack or block, and what it costs.
  - `grants.js`: abilities given to other cards. `worn.js`: Auras and Equipment with conditions. `typefx.js`: types, base sizes.
  - `permits.js`: playing cards from other zones or at other times. `asenters.js`: "As ~ enters, …". `twice.js`: "triggers an additional time".
  - These import each other in circles: keep them last in import lists, and don't use an import while a file is loading. `rules.js` reaches later files through hooks on `G` (set in `combatcost.js`).
- `ai.js`, `aicombat.js`: the AI. Settings: Normal, and Smarter (slower).
- Speed on big boards: anything that only reads the board and asks about many cards belongs inside `withReadCache` (`state.js`), so each card is worked out once; nothing may change inside it. Planning copies come from `fixedCopy`, a player's board strength from `threatLevel` (noted per board), and `T.breathe` lets the screen draw during long trigger chains. After a speed change, play the same seeds before and after (`soak.mjs`): the winners must match.
- `strength.js`: deck scores ("Match my deck"). `ratings.js` is generated: don't edit it by hand.
- `knockout.js`: the 3D bowling scene when a player loses (one time in four: `KNOCKOUT_CHANCE`; colours per look in `LOOKS`; needs `vendor/three.module.min.js`, loaded the first time it plays). The AI waits for it through `hooks.wait`. A new look needs an entry there, in `theme.js` and in both Look menus.
- `moments.js`: the rare animations for big creatures, commanders, planeswalkers and board wipes. `RARE` sets how often; `farewell` in `state.js` notes how each one left. Keep them rare: at most one a game. `MILESTONES` there (max speed, meld, the Ring, a dungeon, the city's blessing, the monarch) play once a game per player at most, with better odds the harder they are to reach.
- `ui.js`, `main.js`, `builder.js`, `library.js`: screens. `data.js`: cards and precons.
- `cardpics.js`: card pictures that don't load. Draw a card's picture with `picSrc(address)` and `onerror="window.cardImgError(this)"`, with its text underneath: a failed picture is asked for once per address however often the board is drawn, and appears when it works.
- `tests/lib.mjs`: test helpers (`fresh`, `put`, `resolve`, `card`, `settle`). Copy a recent file in `tests/cards/` as a starting point.

## Fixing a reported card
1. `npm run card "Name"` and check what the text really says.
2. Write a failing test in `tests/cards/`.
3. Fix the general rule when other cards share the wording; use `CARD_FX` only for a true one-off.
4. `npm run test:cards`, then the full suite before shipping.

Traps seen before: the tests don't load `ui.js`, which hangs its own things on the engine (`T.choosers` is a getter there), so an AI change can pass every test and still freeze the app: play it with `in-app.cjs`; regexes without `^` and `$` matching half a condition; splitting on "or" inside "2 or less"; `G.s` is replaced on a new game, so don't hang hooks on `G`; "coverage" only means a spell, trigger or activated ability is recognised. It says nothing about ongoing text ("Creatures you control …", "You may play …"): use `dead-lines.mjs` for that, and check what a card actually does. A loose regex such as `untap (.+)` can swallow a second instruction ("… and after this phase, there is an additional combat phase").

## To do
- Small starter bug: some log lines show a raw `~` instead of the card's name (Supernatural Stamina: `gains +2/+0, "when ~ dies, …"`).
- `dead-lines.mjs` has been run over the whole pool once. Most of what it still flags is harmless (it can't see choices, attack costs or cast conditions), so test a card before changing code. Run it on new sets.
- Every keyword has been played from start to finish once (`tests/cards/mechanics.test.mjs`, `ongoing.test.mjs`). Known gaps: banding and "bands with other", dice rerolls (Monitor Monitor, Xenosquirrels), Illusionary Mask, Bludgeon Brawl, Land Equilibrium, Trove of Temptation, draft-only text (Cogwork Librarian and friends).
- The 835 most played cards and the 745 most played commanders have been played and read against their text once (`trace.mjs`, `tests/cards/top500.test.mjs`, `counterspells.test.mjs`).
- Ninjutsu and sneak: `unblockedAttackers`, `returnAttacker` and `joinStrike` in `cast.js`, the buttons after blocks in `strikeWays` (`ui.js`), the AI in `ninjaPlan` and `ninjaStrike` (`ai.js`), tests in `tests/cards/ninjutsu.test.mjs`. The AI only sneaks creatures, not sorceries and instants.
- Modes and dilemmas: modes are picked as a spell is cast or an ability is activated (`pickModes` in `effects.js`, called from `cast.js`); triggers pick theirs as they resolve. `faceDilemma` counts one per choice, copies use `asCopy`, tests in `tests/cards/dilemma.test.mjs`. A card with its own code for "choose one" must call `faceDilemma` itself. Modes picked at random don't count (no official ruling found).
- Counterspells: `counterAims`, `counterIf` and `counterPaid` in `effects.js` read which spells they can hit; the AI's are in `counterWays` in `ai.js` (it resolves the real card, but nobody can respond to it).
- "Coverage" says 98.4%, not counting ongoing text; keep checking popular cards for wrong behaviour, not just missing text.
- Cards from outside the game find nothing; sticker sheets and Attraction lights are random.
- Bigger ideas, none started: 60-card 1v1, accounts and shared decks with online multiplayer, website hosting, a full code review, a new installer with the `server.js` security change.
