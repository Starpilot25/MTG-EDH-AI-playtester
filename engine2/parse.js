// Sentence parser (first family: destroy / exile). Returns an action, or null when it can't read the sentence.
import { parseObjects } from '../public/js/e2/filter.js';

export function parseSentence(sentence) {
  const s = sentence.trim().toLowerCase().replace(/\.$/, '');
  let m;
  // "destroy target creature. it can't be regenerated" — the rider is its own sentence; here: "…, it can't be regenerated"
  if ((m = s.match(/^destroy (.+?)(?:\. (?:it|they) can't be regenerated)?$/))) {
    const o = parseObjects(m[1]);
    return o ? { act: 'destroy', obj: o, noRegen: /can't be regenerated/.test(s) } : null;
  }
  // whole graveyards: "exile all graveyards", "exile each opponent's graveyard", "exile target player's graveyard"
  if ((m = s.match(/^exile (all graveyards|each opponent's graveyard|target player's graveyard|target opponent's graveyard|your graveyard|that player's graveyard|each player's graveyard)$/))) {
    const w = m[1];
    return { act: 'exileGraveyard', who: /^all|each player/.test(w) ? 'all' : /each opponent/.test(w) ? 'opponents' : /^your/.test(w) ? 'you' : /^that/.test(w) ? 'thatplayer' : w.includes('opponent') ? 'target opponent' : 'target player' };
  }
  if ((m = s.match(/^exile (.+)$/))) {
    if (/ until | at the beginning | then | with .* counters? on | face down/.test(m[1])) return null; // later families
    const o = parseObjects(m[1]);
    return o ? { act: 'exile', obj: o } : null;
  }
  return null;
}
