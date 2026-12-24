// Whole games in the real app: precon v precon, a bot clicks for the person. usage: node uigames.cjs <url> <games> <smart|normal> <seconds per game> [seed]
// needs playwright and Chrome (not part of npm install). Prints each game's result, any error on the page, and STUCK when nothing moves for 25 seconds.
const { chromium } = require('playwright'); const zlib = require('zlib'), fs = require('fs');
const pool = JSON.parse(zlib.gunzipSync(fs.readFileSync(require('path').join(__dirname, '../data/pool.json.gz'))));
const byName = new Map(); for (const c of pool) { byName.set(c.name, c); byName.set(c.name.split(' // ')[0], c); }
// a sixth argument plays a pod: 3 = three AI opponents
const [url, games, think, secs, seed] = [process.argv[2], +process.argv[3], process.argv[4], +process.argv[5], +process.argv[6] || 1];
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
  for (let g = 0; g < games; g++) {
    const pg = await b.newPage({ viewport: { width: 1400, height: 900 } }); const errs = [];
    pg.on('pageerror', (e) => errs.push('ERR ' + String(e.stack || e).slice(0, 600))); pg.on('console', (m) => { if (m.type() === 'error' && !/Failed to load|net::/.test(m.text())) errs.push('CON ' + m.text().slice(0, 600)); });
    await pg.route(/scryfall\.io|google/, (r) => r.abort());
    await pg.route('https://api.scryfall.com/**', async (route) => { const u = new URL(route.request().url()); if (u.pathname === '/cards/collection') { const ids = JSON.parse(route.request().postData()).identifiers; const data = [], nf = []; for (const i of ids) (byName.get(i.name) ? data.push(byName.get(i.name)) : nf.push(i)); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data, not_found: nf }) }); } return route.fulfill({ status: 404, body: '{}' }); });
    try {
      await pg.goto(url); await pg.waitForTimeout(500);
      await pg.evaluate(async (t) => { const S = await import('/js/state.js'); S.G.settings.aiThinking = t; S.G.settings.aiSpeed = 0; }, think);
      const picked = []; const pods = +process.argv[7] || 1; if (pods > 1) { const bs = await pg.$$('.pod-pick button'); await bs[pods - 1].click(); await pg.waitForTimeout(300); }
      for (const [k, pid] of ['p', 'ai', 'ai2', 'ai3'].slice(0, pods + 1).entries()) {
        await pg.click(`.deck-slot[data-pid=${pid}] .seg [data-mode=precon]`);
        picked.push(await pg.evaluate(({ pid, n }) => { const box = document.querySelector(`.deck-slot[data-pid=${pid}] .mode[data-mode=precon]`), s = box.querySelector('select'); if (!s) return 'NOSELECT ' + box.innerHTML.slice(0, 300); const o = [...s.options].filter((x) => x.value); const c = o[n % o.length]; s.value = c.value; s.dispatchEvent(new Event('change', { bubbles: true })); return c.textContent; }, { pid, n: (seed + g) * (k ? 37 : 53) + k * 11 }));
        await pg.click(`.deck-slot[data-pid=${pid}] .load`); await pg.waitForTimeout(900);
      }
      await pg.waitForSelector('#start:not([disabled])', { timeout: 30000 }); await pg.click('#start'); await pg.waitForTimeout(1800);
      for (let k = 0; k < 40 && !(await pg.$('.mull-card')); k++) { const ok = await pg.$('#dialog button.primary'); if (ok) await ok.click({ timeout: 500 }).catch(() => {}); await pg.waitForTimeout(700); }
      if (!(await pg.$('.mull-card'))) throw new Error('no opening hand: ' + (await pg.evaluate(() => (document.querySelector('#dialog') || {}).innerText || document.body.innerText)).slice(0, 200)); await pg.click('#dialog button.primary');
      const t0 = Date.now(); let last = '', since = Date.now(), end = 'time up', q = null, n = 0;
      while (Date.now() - t0 < secs * 1000) {
        q = await Promise.race([pg.evaluate(async () => { const S = await import('/js/state.js'), g = S.G.s; const d = document.querySelector('#dialog'); return g ? { turn: g.turn, active: g.active, step: g.step, win: g.winner, logs: g.log.length, dlg: d && !d.hidden && d.innerText ? d.innerText.slice(0, 200).replace(/\n/g, ' / ') : null, ban: ((document.querySelector('#banner, .combat-bar') || {}).innerText || '').slice(0, 120), tail: g.log.slice(-3).map((l) => String(l.html || l.text || l.msg || '').replace(/<[^>]+>/g, '').slice(0, 140)), life: Object.values(g.players).map((p) => p.life) } : null; }), new Promise((r) => setTimeout(() => r('HUNG'), 15000))]);
        if (q === 'HUNG') { end = 'PAGE HUNG'; break; } if (!q) { end = 'left game'; break; } if (q.win) { end = 'won by ' + q.win; break; }
        const j = JSON.stringify([q.turn, q.step, q.logs, q.active]); if (j !== last) { last = j; since = Date.now(); } else if (Date.now() - since > 25000) { end = 'STUCK'; break; }
        n++;
        await pg.evaluate((n) => {
          const v = (x) => x && x.offsetParent !== null && !x.disabled; const R = (a) => a[Math.floor(Math.random() * a.length)]; const d = document.querySelector('#dialog');
          if (d && !d.hidden && d.innerText) { const pr = [...d.querySelectorAll('button.primary')].filter(v); if (pr.length) return pr[0].click(); const it = [...d.querySelectorAll('[data-iid], .choice, .opt, label')].filter(v), bt = [...d.querySelectorAll('button')].filter(v); if (it.length && (n % 6 || !bt.length)) return R(it).click(); if (bt.length) return R(bt).click(); }
          const tg = [...document.querySelectorAll('.targetable, [data-tgt-player], .can-target, .legal')].filter(v); if (tg.length && n % 5) return R(tg).click();
          const bn = [...document.querySelectorAll('#banner button, .combat-bar button')].filter(v); if (bn.length) return R(bn).click();
          const hand = [...document.querySelectorAll('.playable, .castable')].filter(v); if (hand.length && n % 4) return R(hand).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
          const nx = document.querySelector('#btn-next'); if (v(nx)) nx.click();
        }, n).catch(() => {});
        await pg.waitForTimeout(60);
      }
      console.log(`game ${g} [${picked.join(' v ')}] ${end} | turn ${q && q.turn} ${q && q.step} life ${q && q.life} log ${q && q.logs}`); if (/STUCK|HUNG/.test(end)) console.log('   ', JSON.stringify(q).slice(0, 800));
    } catch (e) { console.log(`game ${g} bot: ${String(e).slice(0, 300)}`); }
    for (const e of [...new Set(errs)].slice(0, 5)) console.log('   ', e);
    await pg.close().catch(() => {});
  }
  await b.close();
})();
