// "Choose a target" prompts, one at a time. Two can be wanted at once: a trigger of yours during an AI's turn while you're also activating
// something. The second waits for the first; none may be dropped, because the game is waiting for each answer.
import { card } from './state.js';

const line = [];
let now = null; // { req, resolve, reject, zones }
export const currentPrompt = () => now;
function next() {
  now = null;
  while (!now && line.length) {
    const p = line.shift();
    // what could be chosen may have left while it waited
    p.req.candidates = p.req.candidates.filter((i) => card(i) && card(i).zone === p.zones[i]);
    if (p.req.candidates.length || (p.req.players || []).length) now = p; else p.resolve(null);
  }
}
export function askTarget(req, resolve, reject) {
  const p = { req: { ...req, candidates: req.candidates.slice() }, resolve, reject, zones: Object.fromEntries(req.candidates.map((i) => [i, card(i) && card(i).zone])) };
  if (now) line.push(p); else now = p;
}
// take the prompt that's showing off the screen (its answer is the caller's job) and show the next
export function takePrompt() { const p = now; next(); return p; }
// leaving the table: nothing is answered any more
export function dropPrompts() { now = null; line.length = 0; }
