// Looks for the app: 'broadcast' (default), 'spellbook', 'arcade', 'desk', 'pizza', or 'classic' (the original style.css on its own).
// The theme stylesheet is <link id="theme-css"> in index.html; this points it at css/theme-<look>.css (or switches it off for Classic),
// and after each render fills in the few values the theme draws from game state.
import { G } from './state.js';
import { DB } from './data.js';

const KEY = 'edhpt:theme';
export const THEMES = ['broadcast', 'spellbook', 'arcade', 'desk', 'pizza', 'meadow', 'refinery', 'glass', 'bowling', 'cosmic', 'classic'];

export function currentTheme() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY));
    return THEMES.includes(v) ? v : 'broadcast';
  } catch (e) {
    return 'broadcast';
  }
}

// Apply a look to the main window and any pop-out windows (docs)
export function applyTheme(t, docs = []) {
  if (!THEMES.includes(t)) t = 'broadcast';
  try { localStorage.setItem(KEY, JSON.stringify(t)); } catch (e) { /* private mode: just don't remember it */ }
  for (const d of [document, ...docs]) themeDoc(d, t);
}

// Make one document (a pop-out window) match the current look
export function themeDoc(d, t = currentTheme()) {
  d.documentElement.dataset.theme = t;
  let link = d.getElementById('theme-css');
  if (!link && d !== document) {
    link = d.createElement('link');
    link.id = 'theme-css';
    link.rel = 'stylesheet';
    d.head.appendChild(link);
  }
  if (!link) return;
  if (t !== 'classic') {
    const href = `${location.origin}/css/theme-${t}.css`;
    if (link.href !== href) link.href = href;
  }
  link.disabled = t === 'classic';
  glassExtras(d, t === 'glass');
}

// Liquid Glass: an SVG lens filter (the panels bend what's behind them at their edges) and a light that follows the pointer
const glassOn = new WeakMap();
function glassExtras(d, on) {
  const w = d.defaultView;
  if (!w) return;
  if (on && !d.getElementById('glass-lens')) {
    const box = d.createElement('div');
    box.innerHTML = `<svg id="glass-lens" width="0" height="0" style="position:absolute;width:0;height:0" aria-hidden="true" focusable="false">
      <filter id="glass-refract" x="-5%" y="-5%" width="110%" height="110%" color-interpolation-filters="sRGB">
        <feTurbulence type="fractalNoise" baseFrequency="0.008 0.012" numOctaves="2" seed="7" result="n"/>
        <feGaussianBlur in="n" stdDeviation="2" result="nb"/>
        <feDisplacementMap in="SourceGraphic" in2="nb" scale="38" xChannelSelector="R" yChannelSelector="G" result="d"/>
        <feGaussianBlur in="d" stdDeviation="14"/>
      </filter></svg>`;
    d.body.appendChild(box.firstElementChild);
  }
  const prev = glassOn.get(d);
  if (on && !prev) {
    let raf = 0, x = 0, y = 0;
    const move = (e) => {
      x = e.clientX; y = e.clientY;
      if (raf) return;
      raf = w.requestAnimationFrame(() => { raf = 0; d.documentElement.style.setProperty('--mx', x + 'px'); d.documentElement.style.setProperty('--my', y + 'px'); });
    };
    w.addEventListener('pointermove', move, { passive: true });
    glassOn.set(d, move);
  } else if (!on && prev) {
    w.removeEventListener('pointermove', prev);
    glassOn.delete(d);
    d.documentElement.style.removeProperty('--mx');
    d.documentElement.style.removeProperty('--my');
  }
}

const MANA = { W: '#efe3b4', U: '#4d93d6', B: '#8a7393', R: '#de5b3f', G: '#4fa864' };
const idBar = new Map(); // pid -> css gradient (commanders don't change mid-game, so cache per game)
let idGame = null;
function identityBar(pid) {
  const s = G.s;
  if (idGame !== s) { idBar.clear(); idGame = s; }
  if (idBar.has(pid)) return idBar.get(pid);
  const set = new Set();
  for (const c of Object.values(s.cards)) if (c.isCommander && c.owner === pid) for (const k of (DB[c.def] || {}).ci || []) set.add(k);
  const cols = 'WUBRG'.split('').filter((k) => set.has(k)).map((k) => MANA[k]);
  const bar = !cols.length ? '#a39e93' : cols.length === 1 ? cols[0] : `linear-gradient(90deg, ${cols.map((x, i) => `${x} ${(i * 100) / cols.length}% ${((i + 1) * 100) / cols.length}%`).join(', ')})`;
  // the name plate: a soft blend of the same colours (tinted toward the plate grey so dark text stays readable)
  const tint = (c) => `color-mix(in srgb, ${c} 62%, var(--plate))`;
  const fade = !cols.length ? 'var(--plate)' : cols.length === 1 ? tint(cols[0]) : `linear-gradient(90deg, ${cols.map(tint).join(', ')})`;
  idBar.set(pid, { bar, fade });
  return idBar.get(pid);
}

// After a render: commander-colour plates, damage/poison bar levels, the lit field on your turn
// Liquid Glass: a ripple on a life total that just changed, and a wave of light across the table when the turn passes
let glassTurnKey = null;
const glassLife = new WeakMap();
const glassPulse = new Map(); // pid -> { kind, at }
let glassGame = null;
function glassMoments(d, s) {
  // panels are redrawn each render, so remember each seat's last life total here (per window)
  if (!glassLife.has(d)) glassLife.set(d, new Map());
  const last = glassLife.get(d);
  if (glassGame !== s) { glassGame = s; last.clear(); }
  for (const el of d.querySelectorAll('.life .lval[data-setlife]')) {
    const pid = el.dataset.setlife;
    const v = s.players[pid] ? s.players[pid].life : parseInt(el.textContent, 10);
    const was = last.has(pid) ? last.get(pid) : null;
    last.set(pid, v);
    if (was !== null && !isNaN(v) && v !== was) glassPulse.set(pid, { kind: v < was ? 'glass-hit' : 'glass-heal', at: performance.now() });
    // a redraw mid-ripple: carry on from where it was
    const p = glassPulse.get(pid);
    if (!p) continue;
    const t = performance.now() - p.at;
    if (t > 800) { glassPulse.delete(pid); continue; }
    el.style.animationDelay = `-${Math.round(t)}ms`;
    el.classList.add(p.kind);
  }
  const key = `${s.turn}:${s.active}`;
  if (d === document && glassTurnKey !== null && glassTurnKey !== key) {
    d.body.classList.remove('glass-sweep');
    void d.body.offsetWidth;
    d.body.classList.add('glass-sweep');
    setTimeout(() => d.body.classList.remove('glass-sweep'), 1400);
  }
  if (d === document) glassTurnKey = key;
}
export function decorate(docs = []) {
  const s = G.s;
  if (!s || document.documentElement.dataset.theme === 'classic') return;
  if (document.documentElement.dataset.theme === 'glass') for (const d of [document, ...docs]) glassMoments(d, s);
  for (const d of [document, ...docs]) {
    const panelOf = (pid) => (pid === 'p' ? d.getElementById('my-panel') : d.querySelector(`[data-seat-panel="${pid}"]`) || (pid === 'ai' ? d.getElementById('opp-panel') : null));
    for (const pid of Object.keys(s.players)) {
      const el = panelOf(pid);
      if (!el) continue;
      const { bar, fade } = identityBar(pid);
      if (el.style.getPropertyValue('--id-bar') !== bar) el.style.setProperty('--id-bar', bar);
      if (el.style.getPropertyValue('--id-fade') !== fade) el.style.setProperty('--id-fade', fade);
    }
    for (const m of d.querySelectorAll('.cmd-dmg, .poison')) {
      const v = parseInt((m.querySelector('b') || {}).textContent || '0', 10) || 0;
      const lvl = String(Math.min(1, v / (m.classList.contains('poison') ? 10 : 21)));
      if (m.style.getPropertyValue('--v') !== lvl) m.style.setProperty('--v', lvl);
    }
    const mf = d.getElementById('my-field');
    if (mf) mf.classList.toggle('on-turn', s.active === 'p');
    const mp = d.getElementById('my-panel');
    if (mp) mp.classList.toggle('on-turn', s.active === 'p');
    for (const id of ['opp-panel', 'opp-field']) { const el = d.getElementById(id); if (el) el.classList.toggle('on-turn', s.active === 'ai'); }
  }
}
