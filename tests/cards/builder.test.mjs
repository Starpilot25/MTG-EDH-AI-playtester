// Deck builder logic: list text <-> model, stats and Commander legality, search text, EDHREC page names
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckFromText, deckToText, deckStats, searchQuery, edhrecSlug } from '../../public/js/builder.js';

const C = {
  'Atraxa, Praetors\' Voice': { name: "Atraxa, Praetors' Voice", type_line: 'Legendary Creature — Phyrexian Angel Horror', color_identity: ['W', 'U', 'B', 'G'], cmc: 4, mana_cost: '{G}{W}{U}{B}' },
  'Sol Ring': { name: 'Sol Ring', type_line: 'Artifact', color_identity: [], cmc: 1, mana_cost: '{1}' },
  'Lightning Bolt': { name: 'Lightning Bolt', type_line: 'Instant', color_identity: ['R'], cmc: 1, mana_cost: '{R}' },
  Forest: { name: 'Forest', type_line: 'Basic Land — Forest', color_identity: ['G'], cmc: 0 },
  'Rampant Growth': { name: 'Rampant Growth', type_line: 'Sorcery', color_identity: ['G'], cmc: 2, mana_cost: '{1}{G}' },
  'Relentless Rats': { name: 'Relentless Rats', type_line: 'Creature — Rat', color_identity: ['B'], cmc: 3, mana_cost: '{1}{B}{B}', oracle_text: 'A deck can have any number of cards named Relentless Rats.' },
};
const info = (n) => C[n] || null;

test('text round trip keeps commander, main deck and sideboard', () => {
  const m = deckFromText("Commander\n1 Atraxa, Praetors' Voice\n\nDeck\n1 Sol Ring\n30 Forest\n\nSideboard\n1 Lightning Bolt");
  assert.deepEqual(m.cmds, ["Atraxa, Praetors' Voice"]);
  assert.equal(m.main.get('Forest'), 30);
  const back = deckFromText(deckToText(m));
  assert.deepEqual(back.cmds, m.cmds);
  assert.deepEqual([...back.main].sort(), [...m.main].sort());
  assert.match(deckToText(m), /Sideboard\n1 Lightning Bolt/);
});

test('stats: curve, lands, pips and the legality problems', () => {
  const m = deckFromText("Commander\n1 Atraxa, Praetors' Voice\n\nDeck\n1 Sol Ring\n2 Rampant Growth\n1 Lightning Bolt\n5 Relentless Rats\n90 Forest");
  const st = deckStats(m, info);
  assert.equal(st.total, 100);
  assert.equal(st.lands, 90);
  assert.equal(st.curve[1], 2); // Sol Ring, Bolt
  assert.equal(st.curve[2], 2);
  assert.equal(st.curve[3], 5);
  assert.deepEqual(st.identity, ['W', 'U', 'B', 'G']);
  assert.deepEqual(st.offColour, ['Lightning Bolt']);
  assert.deepEqual(st.dupes, ['Rampant Growth']); // basics and Relentless Rats are fine
  assert.ok(st.problems.some((p) => /Outside your commander/.test(p)));
  assert.ok(!st.problems.some((p) => /short|over 100/.test(p)));
  const empty = deckStats(deckFromText(''), info);
  assert.ok(empty.problems.some((p) => /No commander/.test(p)));
});

test('search text and EDHREC page names', () => {
  assert.equal(searchQuery({ q: 'o:draw', type: 'Creature', mv: '3', onlyIdentity: true }, ['U', 'G']), 'o:draw f:commander id<=UG t:creature mv=3');
  assert.equal(searchQuery({ q: 'atraxa', commanderPick: true }, null), 'atraxa f:commander is:commander');
  assert.equal(searchQuery({ q: '', mv: '7', onlyIdentity: true }, []), 'f:commander id<=C mv>=7');
  assert.equal(edhrecSlug(["Atraxa, Praetors' Voice"]), 'atraxa-praetors-voice');
  assert.equal(edhrecSlug(['Tymna the Weaver', 'Thrasios, Triton Hero']), 'thrasios-triton-hero-tymna-the-weaver');
  assert.equal(edhrecSlug(['Don & Leo, Problem Solvers']), 'don-leo-problem-solvers');
});
