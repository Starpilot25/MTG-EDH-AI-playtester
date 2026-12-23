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
node --no-warnings tools/dev/handlers.mjs "destroy target creature"   # which code reads this sentence
node --no-warnings tools/dev/says-does.mjs 0/2         # compare what each card says with what it does (run 0/2 and 1/2, ~8 min), or give card names
node --no-warnings tests/games/soak.mjs 501 10 12 2    # random-deck AI games: seed, games, rounds, AI seats
node --no-warnings tests/pool/play-all.mjs 0/2         # play every card (run 0/2 and 1/2 side by side)
node --no-warnings tests/games/arena.mjs 77 12 casual  # AI vs AI on precons, to measure an AI change
npm run ship "Title" "note 1" "note 2"                 # version bump, patch notes, manifest, commit, push
```

## Where things are (public/js)
- `effects.js`: turns rules text into actions. Very large: search it, don't read it whole.
  - `on(/regex/, fn, opts)` and `fx(/regex/, fn)` register sentence handlers. Text is lowercase, `~` is the card's name, "you may" is stripped. Later `fx` handlers win; returning `'pass'` hands the sentence to the next one.
  - `CARD_FX['Card Name']` is for one-off cards. `evalCond` reads "if …" conditions (null means it can't read it). `matchesFilter` / `matchesAny` / `legalTargets` decide what a phrase like "artifact or creature" allows.
  - `env.did` is what gets logged; `env.unknown` becomes the "by hand" note.
- `cast.js`: casting, costs, activated abilities. `rules.js`: characteristics, combat math, mana (`manaAbility`, `usableMana`). `statics.js`: continuous effects and counting. `triggers.js`: triggered abilities. `state.js`: zones, moves, state-based actions. `game.js`: turn structure.
- `ai.js`, `aicombat.js`: the AI. Settings: Normal, and Smarter (slower).
- `ui.js`, `main.js`, `builder.js`, `library.js`: screens. `data.js`: cards and precons.
- `tests/lib.mjs`: test helpers (`fresh`, `put`, `resolve`, `card`, `settle`). Copy a recent file in `tests/cards/` as a starting point.

## Fixing a reported card
1. `npm run card "Name"` and check what the text really says.
2. Write a failing test in `tests/cards/`.
3. Fix the general rule when other cards share the wording; use `CARD_FX` only for a true one-off.
4. `npm run test:cards`, then the full suite before shipping.

Traps seen before: regexes without `^` and `$` matching half a condition; splitting on "or" inside "2 or less"; `G.s` is replaced on a new game, so don't hang hooks on `G`; "coverage" only means the text is recognised, so check what a card actually does.

## To do
- Small starter bug: some log lines show a raw `~` instead of the card's name (Supernatural Stamina: `gains +2/+0, "when ~ dies, …"`).
- Providence can't be revealed from the opening hand.
- "Coverage" says 98.3%; keep checking popular cards for wrong behaviour, not just missing text.
- Cards from outside the game find nothing; sticker sheets and Attraction lights are random.
- Bigger ideas, none started: 60-card 1v1, accounts and shared decks with online multiplayer, website hosting, a full code review, a new installer with the `server.js` security change.
