// Runs a parsed action on the live game, using the engine's own state functions and choosers.
import { matches } from '../public/js/e2/filter.js';

// legal objects for an object reference (the candidates a target is chosen from, or everything "all" hits)
export function candidates(obj, ctx) {
  const { S } = ctx;
  if (obj.quant === 'self') return ctx.src && S.card(ctx.src.iid) ? [S.card(ctx.src.iid)] : [];
  if (obj.quant === 'ref') return (ctx.them || (ctx.it ? [ctx.it] : [])).map((x) => S.card(x.iid || x)).filter(Boolean);
  const f = obj.filter;
  const zone = f.zone === 'graveyard?' ? 'graveyard' : f.zone;
  const pool = S.seats().filter((p) => !S.G.s.players[p].lost).flatMap((p) => S.cardsIn(p, zone));
  return pool.filter((c) => matches(f, c, ctx) && (obj.quant !== 'target' || targetable(c, ctx)));
}
function targetable(c, ctx) {
  const { R } = ctx;
  if (c.zone !== 'battlefield') return true;
  if (R.hasKw(c, 'shroud')) return false;
  if (c.controller !== ctx.me && R.hasKw(c, 'hexproof')) return false;
  return true;
}

export async function run(action, ctx) {
  const { S } = ctx;
  if (action.act === 'exileGraveyard') {
    const live = S.seats().filter((p) => !S.G.s.players[p].lost);
    let who = action.who === 'all' ? live : action.who === 'opponents' ? live.filter((p) => p !== ctx.me) : action.who === 'you' ? [ctx.me] : action.who === 'thatplayer' ? [ctx.thatPlayer].filter(Boolean) : null;
    if (!who) who = [await ctx.pickPlayer(action.who)].filter(Boolean);
    const did = [];
    for (const p of who) { const ids = S.cardsIn(p, 'graveyard').map((c) => c.iid); for (const i of ids) S.move(i, 'exile'); did.push(`exiles ${ids.length} cards from ${p}'s graveyard`); }
    return { did, objs: [] };
  }
  // "cards from target player's graveyard", "each creature target opponent controls": that player is chosen first
  const f = action.obj && action.obj.filter;
  if (f && (f.zoneOwner === 'target player' || /^target /.test(f.controller || ''))) ctx.chosenPlayer = await ctx.pickPlayer(f.zoneOwner === 'target player' ? 'target player' : f.controller);
  let objs = candidates(action.obj, ctx);
  if (action.obj.quant === 'target') {
    if (!objs.length) return { did: ['no legal targets'], objs: [] };
    const picks = await ctx.choosers[ctx.me].pickCards({
      prompt: `${action.act === 'destroy' ? 'Destroy' : 'Exile'} ${action.obj.max === 1 ? 'a target' : 'targets'}`, cards: objs.map((c) => c.iid),
      min: Math.min(action.obj.min, objs.length), max: action.obj.max, purpose: action.act, src: ctx.src,
      aiScore: (c) => (c.controller === ctx.me ? -5 : 5) + (ctx.R.cardValue ? ctx.R.cardValue(c) / 3 : 0),
    });
    objs = picks.map((i) => S.card(i)).filter(Boolean);
  }
  const did = [];
  for (const c of objs) {
    if (action.act === 'destroy') { if (S.destroy(c.iid, { noRegen: action.noRegen })) did.push(`destroys ${S.cardName(c)}`); }
    else if (action.act === 'exile') { S.move(c.iid, 'exile'); did.push(`exiles ${S.cardName(c)}`); }
  }
  return { did, objs };
}
