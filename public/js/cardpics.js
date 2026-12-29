// Card pictures that don't load. They come straight from Scryfall's image server, which now and then drops a few requests.
// One helper per address does the asking, however many times the card is drawn: the same address again after a moment, then the
// card's name (in case Scryfall replaced the scan), then every so often until it works. Meanwhile the card shows its text.
import { imageHooks, forgetCachedCard } from './data.js';

const WAITS = [1200, 4000, 'name', 15000, 30000, 60000];
const bad = new Map(); // address -> { name, step, imgs, timer, good }
let nameAt = 0; // Scryfall wants its by-name links asked for slowly

// what to draw for this address: itself, a replacement that works, or null while it isn't loading
export function picSrc(src) {
  const b = src && bad.get(src);
  return !b ? src : b.good || null;
}

const load = (url) => new Promise((done) => { const i = new Image(); i.onload = () => done(true); i.onerror = () => done(false); i.src = url; });
const byName = (src, name) => `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(name.split(' // ')[0])}&format=image&version=${/\/large\//.test(src) ? 'large' : 'normal'}`;

function wentWell(src, b, url) {
  clearTimeout(b.timer);
  if (url === src) bad.delete(src);
  else {
    b.good = url;
    try { forgetCachedCard(b.name); } catch (e) { /* storage blocked */ } // the saved address is out of date: ask again with the next deck
  }
  for (const img of b.imgs) {
    if (!img.isConnected) continue;
    delete img.dataset.pic;
    img.src = url;
    img.style.display = '';
    if (img.parentNode && img.parentNode.classList.contains('noimg')) img.parentNode.classList.remove('noimg');
  }
  b.imgs.clear();
  if (url === src) serverIsBack();
  imageHooks.changed();
}
// one got through: the ones on a long wait needn't sit it out (each at most once every 20 seconds, a few at a time)
function serverIsBack() {
  const now = Date.now();
  let k = 0;
  for (const [src, b] of bad) {
    if (b.good || !b.due || b.due - now < 5000 || now - (b.hurried || 0) < 20000) continue;
    b.hurried = now;
    clearTimeout(b.timer);
    b.step = Math.max(0, b.step - 1); // the wait it was on still counts as to come
    b.due = now + 300 + 60 * k++;
    b.timer = setTimeout(async () => { b.due = 0; if (await load(src)) wentWell(src, b, src); else next(src, b); }, b.due - now);
  }
}
function next(src, b) {
  if (b.good) return;
  const w = WAITS[Math.min(b.step++, WAITS.length - 1)]; // (the last wait repeats)
  let wait = w > 5000 ? w * (0.9 + Math.random() * 0.2) : w; // not all in the same instant
  if (w === 'name') {
    if (!b.name || b.name === 'Face-down') return next(src, b);
    nameAt = Math.max(Date.now(), nameAt + 150);
    wait = nameAt - Date.now();
  }
  b.due = Date.now() + wait;
  b.timer = setTimeout(async () => {
    b.due = 0;
    const url = w === 'name' ? byName(src, b.name) : src;
    if (await load(url)) wentWell(src, b, url); else next(src, b);
  }, wait);
}
// an <img> of a card failed: show its text for now, and start (or join) the asking
export function picFailed(img) {
  const src = img.dataset.pic || img.getAttribute('src') || '';
  if (!/^https?:/.test(src)) return;
  let b = bad.get(src);
  if (b && b.good === src) return;
  if (b && b.good && img.getAttribute('src') !== b.good) { img.removeAttribute('srcset'); img.src = b.good; return; }
  img.removeAttribute('srcset');
  img.dataset.pic = src;
  if (img.parentNode && img.closest('.card, .mull-card, #preview, #mull-zoom')) { img.style.display = 'none'; img.parentNode.classList.add('noimg'); }
  if (!b) { bad.set(src, (b = { name: img.getAttribute('alt') || '', step: 0, imgs: new Set() })); next(src, b); }
  b.imgs.add(img);
}
// back online: ask for everything that's missing right away
export function retryPics() {
  for (const [src, b] of bad) if (!b.good && b.due) { clearTimeout(b.timer); b.step = 0; next(src, b); }
}
if (typeof window !== 'undefined') {
  window.cardImgError = picFailed;
  window.addEventListener('online', retryPics);
  // pictures drawn by the other screens (deck builder, library, test hands)
  document.addEventListener('error', (e) => { const t = e.target; if (t && t.tagName === 'IMG' && !t.hasAttribute('onerror') && t.getAttribute('alt') && /scryfall/.test(t.getAttribute('src') || '')) picFailed(t); }, true);
}
