// Creatures and planeswalkers leaving the table: short scenes with one pin that wears the card's art, on a small screen
// in the middle of the table. They use the alley, the players' colours and the helpers from knockout.js.
import { THREE, V, G, W, SCENES, HOLE, HOLE_AT, clamp, ease, mix, back, rnd, canvas, star, mesh, puff, flow, tumble, pose, dust, noise, tone, boing, plop, makeCrown, playKnockout, canPlay, knockoutSettings } from './knockout.js';
import { DB } from './data.js';
import { farewell } from './state.js';

const TAU = Math.PI * 2, AT = 8.8 - HOLE_AT; // the pin stands on the trapdoor
const glossy = (color, o = {}) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.3, clearcoat: 0.8, envMapIntensity: W.L.env, ...o });

// ---------- the pin: card art on its belly, its colours on its neck, and a crown for a commander. W.info: { colors, commander }
function dress() {
  const p = W.pins[0]; p.home.set(0, 0.75, AT); p.root.position.copy(p.home); W.ball.visible = false;
  return dressPin(p, W.picture, W.info.colors, W.info.commander);
}
function dressPin(p, im, colors = '', commander = false) {
  const b = p.b;
  const art = canvas(512, 400, (g, w, h) => {
    g.fillStyle = '#17121c'; g.fillRect(0, 0, w, h); g.fillStyle = '#ffc93c'; g.fillRect(10, 10, w - 20, h - 20);
    g.save(); g.beginPath(); g.rect(26, 26, w - 52, h - 52); g.clip();
    if (im) { const k = Math.max((w - 52) / im.width, (h - 52) / im.height); g.drawImage(im, (w - im.width * k) / 2, (h - im.height * k) / 2, im.width * k, im.height * k); }
    else { g.fillStyle = W.cols[0]; g.fillRect(0, 0, w, h); g.fillStyle = '#ffe9a8'; star(g, w / 2, h / 2, 130, 5, 0.45); }
    g.restore();
  });
  const belly = [[0.262, 0.2], [0.3, 0.32], [0.328, 0.45], [0.326, 0.53], [0.318, 0.6], [0.293, 0.69], [0.262, 0.77]].map((q) => new THREE.Vector2(...q));
  mesh(new THREE.LatheGeometry(belly, 24, -0.95, 1.9), glossy('#ffffff', { map: art, roughness: 0.4 }), null, b);
  // the stripes on its neck are the card's colours
  const mana = { W: '#fff3c4', U: '#2f8fe8', B: '#3a3040', R: '#e23b2a', G: '#2fa653' }, cs = [...colors].map((c) => mana[c]).filter(Boolean);
  b.children.filter((m) => m.geometry === G.band).forEach((m, i2) => { m.material = glossy(cs.length ? cs[i2 % cs.length] : '#b9b4c0'); m.scale.set(1.04, 1.04, 1.5); });
  if (commander) { const c = makeCrown(); c.scale.setScalar(0.62); c.position.y = 1.43; b.add(c); }
  return p;
}
const eyes = (p, x, y, size = 1, pupil = 0.044) => p.eyes.forEach((e) => { e.scale.setScalar(size); e.userData.p.position.set(x, y, 0.062); e.userData.p.scale.setScalar(pupil); });
const tick = (dt) => { W.hats.forEach((o) => tumble(o, dt)); flow(W.fire, dt); flow(W.smoke, dt); };

// ---------- exiled, the rare one: a flying saucer
function setupUfo() {
  const p = dress(), u = W.ufo = new THREE.Group(), hull = glossy('#c9d2e0', { metalness: 0.8, roughness: 0.2, envMapIntensity: W.L.env * 1.5 });
  mesh(G.ball, hull, null, u).scale.set(1.25, 0.24, 1.25); mesh(new THREE.TorusGeometry(1.2, 0.07, 12, 60), glossy(W.L.cap), null, u).rotation.x = Math.PI / 2;
  mesh(G.ball, glossy('#bff6ff', { transparent: true, opacity: 0.35, roughness: 0.05, depthWrite: false }), V(0, 0.16, 0), u).scale.set(0.6, 0.68, 0.6);
  // the pilot
  const green = glossy('#7dde3a'), pilot = new THREE.Group(); mesh(G.pin, green, null, pilot); for (const k of [-1, 1]) { const e = mesh(G.small, glossy('#120d18', { roughness: 0.05 }), V(k * 0.1, 1.27, 0.17), pilot); e.scale.set(0.085, 0.12, 0.05); e.rotation.z = k * 0.4; mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.3, 6), green, V(k * 0.09, 1.6, 0), pilot).rotation.z = -k * 0.3; mesh(G.small, glossy('#ffd95a'), V(k * 0.135, 1.75, 0), pilot).scale.setScalar(0.045); }
  pilot.scale.setScalar(0.52); pilot.position.y = -0.04; u.add(pilot); W.pilot = pilot;
  W.lamps = ['#fff3c4', '#3b9dff', '#a35cff', '#ff4a3b', '#3ddc6a'].flatMap((c, i) => [0, 5].map((o) => { const a = (i + o) / 10 * TAU, m = mesh(G.small, new THREE.MeshStandardMaterial({ color: c, emissive: c }), V(Math.sin(a) * 1.06, -0.1, Math.cos(a) * 1.06), u); m.scale.setScalar(0.085); m.userData.i = i + o; return m; }));
  W.beam = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.95, 1, 40, 1, true), new THREE.MeshBasicMaterial({ color: '#9dffc4', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false })); W.s.add(W.beam);
  W.spot = new THREE.Mesh(new THREE.CircleGeometry(0.95, 40), new THREE.MeshBasicMaterial({ color: '#9dffc4', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false })); W.spot.rotation.x = -Math.PI / 2; W.spot.position.set(0, 0.012, AT); W.s.add(W.spot);
  W.s.add(u); u.position.set(0, 9, AT); p.glove = p.hands[0];
}
function stepUfo(s, dt) {
  const p = W.pins[0], u = W.ufo, down = back((s - 0.55) / 0.55), away = clamp((s - 2.62) / 0.42), on = ease((s - 1.05) / 0.12) * (1 - ease((s - 2.32) / 0.1)), lift = clamp((s - 1.2) / 1.1), fear = ease((s - 0.62) / 0.2);
  u.visible = s > 0.5; u.position.set(-Math.sin(clamp((s - 2.42) / 0.2) * Math.PI) * 0.35 + away * away * 9, mix(8, 3.15, down) + Math.sin(s * 5) * 0.05 + away * away * 5, AT - away * 3); u.rotation.set(0.34, 0, -0.1 - away * 0.5); W.pilot.rotation.y = Math.sin(s * 3) * 0.4;
  for (const m of W.lamps) m.material.emissiveIntensity = Math.sin(s * 16 - m.userData.i * 1.26) > 0 ? 2.4 : 0.15;
  W.beam.material.opacity = on * (0.26 + 0.05 * Math.sin(s * 40)); W.spot.material.opacity = on * 0.4; const h = u.position.y - 0.15; W.beam.scale.y = h; W.beam.position.set(u.position.x, h / 2, AT);
  W.fireL.color.set('#9dffc4'); W.fireL.position.set(0, 2.2, AT + 0.6); W.fireL.intensity = on * 16;
  if (on > 0.5) for (let i = 0; i < 2; i++) { const a = rnd(0, TAU), q = rnd(0.2, 0.8); puff(W.fire, V(Math.cos(a) * q, rnd(0, 1), AT + Math.sin(a) * q), V(-Math.cos(a) * 0.25, rnd(1.6, 3), -Math.sin(a) * 0.25), rnd(0.5, 0.9), 0.09, '#b8ffd6', { a: 0.8 }); }
  pose(p, s, fear, 0.66);
  if (s > 0.6) eyes(p, 0, 0.034, 1.28, 0.03);
  if (lift > 0) { // legs would kick, if it had any
    const e = lift * lift * (3 - 2 * lift), k = mix(1, 0.24, ease((lift - 0.45) / 0.55)); p.root.position.set(Math.sin(s * 6) * 0.08 * (1 - lift), mix(0.75, u.position.y - 0.1, e), AT); p.root.rotation.set(Math.sin(s * 9) * 0.22, e * 7, Math.sin(s * 7) * 0.32); p.root.scale.setScalar(k);
    p.hands.forEach((q, i) => { if (q !== p.dropped) q.position.set((i ? 1 : -1) * 0.5, 0.85 + 0.28 * Math.sin(s * 34 + i * 3), 0.1); }); p.mouth.scale.set(0.05, 0.065, 0.02);
    p.root.visible = lift < 1;
  }
  // one glove doesn't make it
  if (s > 1.95 && !p.dropped) { p.dropped = p.glove; W.s.attach(p.glove); p.hands[0] = new THREE.Group(); p.glove.scale.setScalar(0.1); p.gv = { root: p.glove, v: V(0.25, 0.6, 0.9), w: V(3, 1, 2), r: 0.1, h: 0.1, hat2: true }; W.hats.push(p.gv); }
  tick(dt);
}
function shotUfo(s) {
  if (s < 0.6) return { p: V(-0.5, 1.15, 2.6), t: V(0, 0.95, AT), f: 38 };
  const k = ease((s - 0.6) / 0.6), e = ease((s - 2.5) / 0.7); return { p: V(mix(-0.5, -1.1, k), mix(1.15, 0.75, k), mix(2.6, 4.7, k) - e * 0.4), t: V(0, mix(0.95, 1.95, k) - e * 0.35, AT), f: mix(38, 46, k) };
}

// ---------- sacrificed: a trapdoor
function setupTrap() {
  dress(); W.under.visible = false;
  const dark = new THREE.MeshBasicMaterial({ color: '#0b0609', side: THREE.BackSide }), glow = canvas(64, 256, (g, w, h) => { const q = g.createLinearGradient(0, 0, 0, h); q.addColorStop(0, '#0b0609'); q.addColorStop(0.45, '#2a0a08'); q.addColorStop(1, '#ff5a1c'); g.fillStyle = q; g.fillRect(0, 0, w, h); });
  const wall = new THREE.MeshBasicMaterial({ map: glow, side: THREE.BackSide }), shaft = new THREE.Mesh(new THREE.BoxGeometry(HOLE * 2, 3, HOLE * 2), [wall, wall, new THREE.MeshBasicMaterial({ visible: false }), new THREE.MeshBasicMaterial({ color: '#ff7a2a', side: THREE.BackSide }), wall, dark]); shaft.position.set(0, -1.51, AT); W.s.add(shaft);
  const rimM = glossy('#ffc93c', { metalness: 0.7 }); for (const [x, z, w, d] of [[0, HOLE, 1.24, 0.06], [0, -HOLE, 1.24, 0.06], [HOLE, 0, 0.06, 1.18], [-HOLE, 0, 0.06, 1.18]]) mesh(new THREE.BoxGeometry(w, 0.03, d), rimM, V(x, 0.008, AT + z), W.s);
  W.doors = [-1, 1].map((k) => { const h = new THREE.Group(); h.position.set(k * HOLE, 0, AT); mesh(new THREE.BoxGeometry(HOLE - 0.01, 0.05, HOLE * 2 - 0.04), glossy(W.L.wood[1], { roughness: 0.5 }), V(-k * HOLE / 2, -0.022, 0), h); mesh(G.small, rimM, V(-k * (HOLE - 0.09), 0.012, 0), h).scale.set(0.045, 0.02, 0.045); W.s.add(h); return h; });
}
function stepTrap(s, dt) {
  const p = W.pins[0], open = clamp((s - 0.62) / 0.13), shut = ease((s - 2.42) / 0.12), swing = open < 1 ? open * open : 1 + Math.exp(-(s - 0.75) * 7) * Math.sin((s - 0.75) * 26) * 0.2;
  W.doors.forEach((h, i) => { h.rotation.z = (i ? 1 : -1) * 1.62 * swing * (1 - shut); });
  W.fireL.color.set('#ff6a1c'); W.fireL.position.set(0, 0.35, AT + 0.25); W.fireL.intensity = open * (1 - shut) * (7 + rnd(-1.5, 1.5));
  const fear = ease((s - 1.0) / 0.12), fall = Math.max(0, s - 1.93), y = 0.75 - 13 * fall * fall;
  pose(p, s, s < 0.62 ? 0 : 0.25, 0.68); p.b.rotation.z = 0;
  if (s > 0.62 && s < 1.93) p.root.position.y = 0.75 + Math.sin(s * 9) * 0.015; // hasn't noticed yet
  const lookDown = ease((s - 0.92) / 0.1) * (1 - ease((s - 1.32) / 0.09)); if (s > 0.62) eyes(p, 0, mix(0, -0.036, lookDown), 1 + 0.3 * fear, mix(0.044, 0.026, fear));
  p.b.rotation.x = 0.32 * lookDown; if (s > 1.0) p.mouth.scale.set(0.03, 0.02, 0.02);
  const bye = ease((s - 1.45) / 0.1); if (s > 1.4) { p.hands[1].position.set(0.44 + 0.09 * Math.sin(s * 22) * bye, mix(0.62, 1.22, bye), 0.18); p.hands[0].position.set(-0.4, 0.55, 0.12); }
  if (fall > 0) { // the gloves wait a moment, then follow
    p.root.position.y = y; const k = clamp(fall / 0.16); p.b.scale.set(1 - 0.28 * k, 1 + 0.5 * k, 1 - 0.28 * k); const late = Math.max(0, fall - 0.2), hy = 13 * late * late;
    p.hands.forEach((q, i) => { q.position.set((i ? 0.5 : -0.4) / p.b.scale.x, ((i ? 1.22 : 0.6) - hy + 0.75 - y) / p.b.scale.y, 0.18); }); p.mouth.scale.set(0.05, 0.07, 0.02);
    if (s > 2.3 && !W.gone) { W.gone = true; p.root.visible = false; for (let i = 0; i < 46; i++) { const a = rnd(0, TAU); puff(W.fire, V(Math.cos(a) * 0.3, -0.4, AT + Math.sin(a) * 0.3), V(Math.cos(a) * rnd(0, 0.7), rnd(3, 7), Math.sin(a) * rnd(0, 0.7)), rnd(0.35, 0.8), rnd(0.15, 0.4), ['#ff5a0c', '#ffb52e', '#ff3408'][i % 3], { g: 6, a: 0.6 }); } }
  }
  if (s > 2.52 && !W.slam) { W.slam = true; dust(0, AT, 26); }
  tick(dt);
}
function shotTrap(s) {
  const k = ease((s - 0.55) / 0.5), e = ease((s - 2.35) / 0.5), bump = Math.max(0, 1 - Math.abs(s - 2.55) / 0.12) * 0.04; return { p: V(mix(-0.4, 0.75, k), mix(1.15, 2.0, k) + e * 0.3, mix(2.7, 3.0, k) + e * 0.7), t: V(0, mix(0.95, 0.62, k) + e * 0.45, AT), f: 40, sh: bump };
}

// ---------- a planeswalker out of loyalty: tries to leave in style
const PX = 1.05; // where the portal is
function setupWalker() {
  const p = dress(), cape = W.cape = mesh(new THREE.LatheGeometry([[0.2, 0.95], [0.24, 0.82], [0.37, 0.55], [0.45, 0.25], [0.52, 0.02]].map((q) => new THREE.Vector2(...q)), 30, Math.PI * 0.56, Math.PI * 0.88), glossy(W.cols[0], { side: THREE.DoubleSide, roughness: 0.65, clearcoat: 0.1 }), null, p.b);
  mesh(new THREE.TorusGeometry(0.2, 0.035, 10, 30), glossy('#ffc93c', { metalness: 0.7 }), V(0, 0.93, 0), p.b).rotation.x = Math.PI / 2; cape.castShadow = true;
  p.eyes.forEach((e) => { e.children[0].material = glossy('#ffffff', { emissive: '#8fe9ff', emissiveIntensity: 0.9 }); }); W.eyeGlow = p.eyes[0].children[0].material; p.eyes[1].children[0].material = W.eyeGlow;
  W.clip = new THREE.Plane(V(-1, 0, 0), 99); p.root.traverse((o) => { if (o.material) { o.material = o.material.clone(); o.material.clippingPlanes = [W.clip]; } }); W.eyeMats = p.eyes.map((e) => e.children[0].material);
  const g = W.portal = new THREE.Group(), swirl = canvas(512, 512, (c, w) => { const q = c.createRadialGradient(256, 256, 10, 256, 256, 256); q.addColorStop(0, '#ffffff'); q.addColorStop(0.25, '#9defff'); q.addColorStop(0.7, '#3a5cff'); q.addColorStop(1, '#2a0a6a'); c.fillStyle = q; c.fillRect(0, 0, w, w); c.lineCap = 'round'; for (let a = 0; a < 7; a++) { c.strokeStyle = a % 2 ? 'rgba(255,255,255,.55)' : 'rgba(140,70,255,.6)'; c.lineWidth = 9 + a; c.beginPath(); for (let i = 0; i < 50; i++) { const t = a / 7 * TAU + i * 0.11, d = 12 + i * 5; c.lineTo(256 + Math.cos(t) * d, 256 + Math.sin(t) * d); } c.stroke(); } });
  W.disc = new THREE.Mesh(new THREE.CircleGeometry(1, 48), new THREE.MeshBasicMaterial({ map: swirl, side: THREE.DoubleSide })); g.add(W.disc); g.add(new THREE.Mesh(new THREE.TorusGeometry(1, 0.075, 14, 60), new THREE.MeshStandardMaterial({ color: '#bff4ff', emissive: '#5fd8ff', emissiveIntensity: 1.8 })));
  g.rotation.y = -Math.PI / 2; g.position.set(PX, 0.98, AT); g.scale.setScalar(0.001); W.s.add(g); W.start = 3;
}
const loyal = (s) => Math.max(0, 3 - [0.3, 0.55, 0.8].filter((t) => s >= t).length);
function stepWalker(s, dt) {
  const p = W.pins[0], hit = [0.3, 0.55, 0.8].reduce((m, t) => (s >= t ? Math.max(m, 1 - (s - t) / 0.16) : m), 0), left = loyal(s);
  if (left < W.start) { W.start = left; const d = left % 2 ? 1 : -1; for (let i = 0; i < 22; i++) puff(W.fire, V(d * 0.3, rnd(0.5, 1), AT + 0.3), V(d * rnd(0, 4), rnd(0, 4), rnd(0, 3)), rnd(0.25, 0.6), rnd(0.08, 0.2), i % 2 ? '#ffd95a' : '#ff6a2c', { g: 8 }); }
  pose(p, s, 0, -9); const glow = left ? 0.9 * left / 3 + hit * 1.5 : s < 1.15 && Math.sin(s * 70) > 0 ? 0.7 : 0; for (const m of W.eyeMats) m.emissiveIntensity = glow;
  p.b.rotation.z = (left % 2 ? 1 : -1) * 0.22 * hit; eyes(p, 0, 0, 1 + 0.25 * hit); if (hit > 0.2) p.mouth.scale.set(0.045, 0.04, 0.02);
  const size = 0.95 * back((s - 1.1) / 0.3) * (s < 1.98 ? 1 : mix(1, 0.36, ease((s - 1.98) / 0.1))) * (1 - ease((s - 2.98) / 0.12)); W.portal.scale.setScalar(Math.max(0.001, s > 1.1 ? size : 0)); W.disc.rotation.z = -s * 5;
  W.fireL.color.set('#7fdcff'); W.fireL.position.set(PX - 0.6, 1.2, AT + 0.6); W.fireL.intensity = s > 1.1 ? 10 * Math.max(0, size) : 0;
  if (size > 0.1 && s > 1.1) for (let i = 0; i < 2; i++) { const a = rnd(0, TAU); puff(W.fire, V(PX, 0.98 + Math.sin(a) * size, AT + Math.cos(a) * size), V(rnd(-1.2, 0), Math.cos(a) * 1.5, -Math.sin(a) * 1.5), rnd(0.2, 0.5), rnd(0.06, 0.14), '#8fe9ff', { a: 0.9 }); }
  W.clip.constant = s > 1.6 ? PX : 99;
  // a proud wave, a turn, and a dive head first into a portal that closes too soon
  const turn = ease((s - 1.32) / 0.2), dive = clamp((s - 1.66) / 0.32), stuck = s > 1.98 && s < 2.86, pop = clamp((s - 2.86) / 0.13);
  if (s > 0.95 && dive === 0) { const w = ease((s - 0.98) / 0.1) * (1 - ease((s - 1.4) / 0.1)); p.hands[1].position.set(0.46, mix(0.62, 1.15, w), 0.16 + 0.05 * Math.sin(s * 20)); p.b.rotation.y = 1.25 * turn; p.b.scale.set(1 + 0.12 * ease((s - 1.52) / 0.1), 1 - 0.16 * ease((s - 1.52) / 0.1), 1 + 0.12 * ease((s - 1.52) / 0.1)); }
  if (dive > 0) {
    const a = ease(dive) * Math.PI / 2, wig = stuck ? Math.sin(s * 31) : 0, cx = mix(0, PX - 0.02, dive) + pop * 1.6; p.b.rotation.y = 1.25 * (1 - dive); p.b.scale.set(1, 1, 1);
    p.root.rotation.set(0, 0, -a + wig * 0.13); p.root.position.set(cx + wig * 0.025, mix(0.75, 0.98, dive) + Math.sin(dive * Math.PI) * 0.42, AT);
    // the gloves are left outside, waving for help
    p.hands.forEach((q, i) => { q.position.set((i ? 1 : -1) * 0.5, (stuck ? 0.42 : 0.6) + 0.12 * Math.sin(s * 28 + i * 2.5), 0.22); });
    if (stuck && rnd() < 0.5) puff(W.smoke, V(PX - 0.05, 1.3, AT + 0.2), V(rnd(-1, 0), rnd(0.4, 1.2), rnd(0, 0.8)), 0.4, 0.08, '#ffffff', { a: 0.8 });
    if (pop > 0 && !W.popped) { W.popped = true; W.s.attach(W.cape); W.cape.material.clippingPlanes = null; W.cape.position.set(PX - 0.6, 1.25, AT + 0.1); W.capeAt = s; dust(PX - 0.4, AT, 12); }
    if (pop >= 1) p.root.visible = false;
  }
  if (W.capeAt) { const t = s - W.capeAt, y = Math.max(0.03, 1.25 - t * 0.95); W.cape.position.set(PX - 0.6 + Math.sin(t * 5) * 0.28 * (y > 0.05 ? 1 : 0.4), y, AT + 0.1); W.cape.rotation.set(y > 0.05 ? Math.sin(t * 5) * 0.35 : 0, 1.2, Math.cos(t * 5) * 0.4 * (y > 0.05 ? 1 : 0)); W.cape.scale.y = mix(0.25, 1, clamp(y / 0.6)); }
  tick(dt);
}
function shotWalker(s) {
  const k = ease((s - 1.05) / 0.45), e = ease((s - 2.95) / 0.5), q = Math.max(0, 1 - Math.abs(s - 2.0) / 0.1) * 0.03; return { p: V(mix(0, -0.25, k), mix(1.1, 1.3, k) + e * 0.2, mix(2.5, 3.6, k) + e * 0.5), t: V(mix(0, 0.45, k), mix(1, 0.98, k) + e * 0.4, AT), f: mix(38, 42, k), sh: q };
}

// ---------- breaking things: cuts meshes into shell pieces that fly apart together
function shatter(meshes, from, n, push) {
  const seeds = Array.from({ length: n }, () => { const m = meshes[0]; m.geometry.computeBoundingBox(); const b = m.geometry.boundingBox; return m.localToWorld(V(rnd(b.min.x, b.max.x), rnd(b.min.y, b.max.y), rnd(b.min.z, b.max.z))); }), mid = seeds.map(() => ({ c: V(0, 0, 0), k: 0 })), parts = [];
  for (const m of meshes) {
    m.updateWorldMatrix(true, false); const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry, P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv, by = seeds.map(() => ({ p: [], n: [], u: [] })), nm = new THREE.Matrix3().getNormalMatrix(m.matrixWorld);
    for (let i = 0; i < P.count; i += 3) {
      const v = [0, 1, 2].map((j) => V(P.getX(i + j), P.getY(i + j), P.getZ(i + j)).applyMatrix4(m.matrixWorld)), c = v[0].clone().add(v[1]).add(v[2]).divideScalar(3); let best = 0, bd = 1e9; seeds.forEach((q, j) => { const d = q.distanceToSquared(c); if (d < bd) { bd = d; best = j; } });
      mid[best].c.add(c); mid[best].k++; for (let j = 0; j < 3; j++) { by[best].p.push(v[j]); by[best].n.push(V(N.getX(i + j), N.getY(i + j), N.getZ(i + j)).applyMatrix3(nm).normalize()); by[best].u.push(U ? U.getX(i + j) : 0, U ? U.getY(i + j) : 0); }
    }
    const mt = m.material.clone(); mt.side = THREE.DoubleSide; by.forEach((q, j) => { if (q.p.length) parts.push({ j, q, mt }); }); m.visible = false;
  }
  const pieces = seeds.map((_, j) => { if (!mid[j].k) return null; const root = new THREE.Group(), c = mid[j].c.divideScalar(mid[j].k); root.position.copy(c); W.s.add(root); const d = c.clone().sub(from); return { root, v: V(d.x * push + rnd(-0.8, 0.8), Math.abs(d.y) * push * 0.6 + rnd(0.6, 3), d.z * push + rnd(-0.4, 1.2)), w: V(rnd(-9, 9), rnd(-9, 9), rnd(-9, 9)), r: 0.07, h: 0.05, hat2: true, c }; });
  for (const { j, q, mt } of parts) { const g = new THREE.BufferGeometry(), { c, root } = pieces[j]; g.setAttribute('position', new THREE.Float32BufferAttribute(q.p.flatMap((v) => [v.x - c.x, v.y - c.y, v.z - c.z]), 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(q.n.flatMap((v) => [v.x, v.y, v.z]), 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(q.u, 2)); mesh(g, mt, null, root); }
  W.hats.push(...pieces.filter(Boolean));
}
// let a part of the pin go: it drops and rolls
const drop = (o, v, r) => { W.s.attach(o); W.hats.push({ root: o, v, w: V(rnd(-6, 6), rnd(-3, 3), rnd(-6, 6)), r, h: r, hat2: true }); };
const shell = (p) => p.b.children.filter((m) => m.isMesh && (m.geometry.type === 'LatheGeometry' || m.geometry === G.band));
const blink = (p, s, at) => { const k = 1 - 0.92 * Math.max(0, ...at.map((t) => 1 - Math.abs(s - t) / 0.05)); p.eyes.forEach((e) => { e.scale.y *= k; }); };

// ---------- exiled: kicked out of the alley by a giant bowling shoe
const DOOR = { x: 1.35, y: 0, z: -2.7 }; // three.js is not loaded yet here
function setupKick() {
  const p = dress(); p.home.x = -0.35;
  const frame = glossy(W.L.cap), sky = canvas(256, 512, (g, w, h) => { const q = g.createLinearGradient(0, 0, 0, h); q.addColorStop(0, '#0a1440'); q.addColorStop(1, '#3f56b8'); g.fillStyle = q; g.fillRect(0, 0, w, h); g.fillStyle = '#fff6d0'; for (let i = 0; i < 26; i++) star(g, rnd(10, w - 10), rnd(10, h * 0.7), rnd(3, 9), 4, 0.3); g.beginPath(); g.arc(190, 90, 32, 0, 7); g.fill(); g.fillStyle = '#10183c'; g.fillRect(0, h - 70, w, 70); });
  const o = W.door = new THREE.Group(); o.position.copy(DOOR); W.s.add(o); const out = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 2.05), new THREE.MeshBasicMaterial({ map: sky })); out.position.set(0, 1.03, -0.04); o.add(out);
  for (const [x, y, w, h] of [[-0.71, 1.05, 0.14, 2.2], [0.71, 1.05, 0.14, 2.2], [0, 2.15, 1.56, 0.14]]) mesh(new THREE.BoxGeometry(w, h, 0.2), frame, V(x, y, 0), o);
  const sign = canvas(256, 96, (g, w, h) => { g.fillStyle = '#b3121c'; g.fillRect(0, 0, w, h); g.fillStyle = '#fff'; g.font = '800 74px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('EXIT', w / 2, h / 2 + 5); }); mesh(new THREE.BoxGeometry(0.86, 0.32, 0.12), new THREE.MeshStandardMaterial({ map: sign, emissiveMap: sign, emissive: '#fff', emissiveIntensity: 0.9 }), V(0, 2.42, 0), o);
  W.leaves = [-1, 1].map((k) => { const h = new THREE.Group(); h.position.set(k * 0.64, 0, 0.02); mesh(new THREE.BoxGeometry(0.63, 2.05, 0.05), glossy(W.L.stars[0]), V(-k * 0.32, 1.03, 0), h); mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.07, 28), glossy('#bfe9ff', { roughness: 0.05 }), V(-k * 0.32, 1.5, 0), h).rotation.x = Math.PI / 2; o.add(h); return h; });
  // the leg and its shoe
  const leg = W.leg = new THREE.Group(), red = glossy(W.L.stars[1]), cream = glossy('#fff1d2'), sole = glossy('#4a2c1a', { roughness: 0.6 }); mesh(new THREE.CylinderGeometry(0.3, 0.38, 4, 28), glossy('#2b2536', { roughness: 0.9, clearcoat: 0 }), V(0, 2.55, 0), leg); mesh(new THREE.CylinderGeometry(0.27, 0.27, 0.24, 24), cream, V(0, 0.5, 0), leg);
  mesh(G.ball, red, V(-0.02, 0.27, 0), leg).scale.set(0.42, 0.3, 0.33); mesh(G.ball, cream, V(0.42, 0.21, 0), leg).scale.set(0.5, 0.215, 0.32); mesh(G.ball, red, V(0.74, 0.18, 0), leg).scale.set(0.27, 0.185, 0.29); const so = mesh(new THREE.CapsuleGeometry(0.33, 0.78, 8, 24), sole, V(0.3, 0.05, 0), leg); so.rotation.z = Math.PI / 2; so.scale.set(0.17, 1, 1);
  for (let i = 0; i < 4; i++) mesh(new THREE.CapsuleGeometry(0.018, 0.2, 4, 8), glossy('#ffffff'), V(0.2 + i * 0.11, 0.47 - i * 0.03, 0), leg).rotation.x = Math.PI / 2; W.s.add(leg);
}
function stepKick(s, dt) {
  const p = W.pins[0], step = clamp((s - 0.42) / 0.16), draw = ease((s - 1.18) / 0.26), kick = clamp((s - 1.46) / 0.1), rest = ease((s - 1.85) / 0.4), hitAt = 1.53;
  W.leg.position.set(-1.75 - draw * 0.55 * (1 - kick) + kick * 0.85 * (1 - rest), mix(4.5, 0, step * step) + draw * 0.35 * (1 - rest) + kick * 0.25 * (1 - rest) + rest * rest * 0, AT + 0.02); W.leg.rotation.z = -0.55 * draw * (1 - kick) + 0.75 * kick * (1 - rest); W.leg.rotation.y = 0.12;
  if (s > 0.9 && s < 1.15) W.leg.rotation.z += Math.max(0, Math.sin((s - 0.9) * 25)) * 0.09; // taps its foot
  if (step >= 1 && !W.thud) { W.thud = true; dust(-1.6, AT, 26); }
  if (s < hitAt) {
    const scared = ease((s - 0.56) / 0.12); pose(p, s, scared * 0.9, 0.62); const up = ease((s - 0.75) / 0.3); eyes(p, -0.034 * scared, mix(0, 0.034, up), 1 + 0.28 * scared, mix(0.044, 0.028, scared)); p.b.rotation.y = -0.55 * scared; p.b.rotation.z = -0.12 * up;
  } else {
    if (!W.hit) { W.hit = true; for (let i = 0; i < 40; i++) puff(W.fire, V(-0.6, 0.6, AT + 0.2), V(rnd(-2, 5), rnd(-1, 4), rnd(-2, 3)), rnd(0.25, 0.6), rnd(0.12, 0.35), i % 2 ? '#ffd95a' : '#ffffff', { g: 6 }); }
    const t = (s - hitAt) / 0.42, a = V(-0.35, 0.75, AT), k = Math.min(t, 2.4); p.root.position.set(mix(a.x, DOOR.x, Math.min(k, 1)), mix(a.y, 1.05, k) + Math.sin(clamp(k) * Math.PI) * 0.55, mix(a.z, DOOR.z - 0.1, k)); p.root.rotation.set(-k * 3, 0, -k * 7); p.b.rotation.set(0, 0, 0); p.b.scale.set(1, 1, 1);
    p.hands.forEach((q, i) => q.position.set((i ? 1 : -1) * 0.5, 0.8 + 0.2 * Math.sin(s * 40 + i * 3), 0.12)); p.mouth.scale.set(0.05, 0.07, 0.02); eyes(p, 0, 0, 1.4, 0.026); if (t > 1.45) p.root.visible = false;
  }
  const d = s - hitAt - 0.36, sw = d > 0 ? Math.exp(-d * 2.6) * Math.cos(d * 11) : 0; W.leaves.forEach((h, i) => { h.rotation.y = (i ? -1 : 1) * (d > 0 ? Math.min(1, d * 14) * 1.5 * sw : 0); });
  if (d > 0 && !W.bang) { W.bang = true; for (let i = 0; i < 16; i++) puff(W.smoke, V(DOOR.x + rnd(-0.5, 0.5), rnd(0.2, 1.6), DOOR.z + 0.2), V(rnd(-1, 1), rnd(0, 1), rnd(0.4, 2)), rnd(0.4, 0.8), 0.4, '#fff1da', { a: 0.4, grow: 2 }); }
  W.fireL.color.set('#ffe7b8'); W.fireL.position.set(0.6, 2.2, 1.2); W.fireL.intensity = 5; tick(dt);
}
function shotKick(s) {
  const k = ease((s - 0.4) / 0.35), e = ease((s - 1.5) / 0.4), sh = Math.max(0, 1 - Math.abs(s - 0.6) / 0.14) * 0.05 + Math.max(0, 1 - Math.abs(s - 1.56) / 0.12) * 0.07; return { p: V(mix(-0.35, -0.55, k) + e * 0.55, mix(1.1, 1.2, k) + e * 0.25, mix(2.5, 4.1, k) - e * 0.2), t: V(mix(-0.35, -0.45, k) + e * 1.05, mix(1, 1.15, k) + e * 0.15, AT - e), f: mix(38, 44, k), sh };
}

// ---------- destroyed: cracks, a hopeful pause, and then pieces
function setupShatter() {
  const p = dress(), tex = canvas(1024, 1024, (g, w, h) => { g.lineCap = 'round'; for (let k = 0; k < 9; k++) { let x = rnd(60, w - 60), y = rnd(380, 720), a = rnd(0, TAU); for (const [col, lw] of [['#15101c', 9]]) { g.strokeStyle = col; g.lineWidth = lw; for (let br = 0; br < 4; br++) { let X = x, Y = y, A = a + br * TAU / 4 + rnd(-0.4, 0.4); g.beginPath(); g.moveTo(X, Y); for (let i = 0; i < 7; i++) { A += rnd(-0.75, 0.75); X += Math.cos(A) * rnd(24, 62); Y += Math.sin(A) * rnd(24, 62); g.lineWidth = Math.max(2, lw - i); g.lineTo(X, Y); } g.stroke(); } } } });
  W.cracks = [0.004, 0.012].map((d) => { const m = mesh(G.pin, new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0, depthWrite: false }), null, p.b); m.scale.set(1 + d * 2.4, 1, 1 + d * 2.4); m.castShadow = false; return m; });
  const zig = new THREE.Shape([[0, 0], [0.32, 1.5], [0.08, 1.4], [0.5, 3.2], [0.18, 3.05], [0.62, 5.6], [0.05, 5.6], [-0.18, 2.75], [0.08, 2.9], [-0.22, 1.12], [0.02, 1.2]].map((q) => new THREE.Vector2(...q))); W.bolt = new THREE.Mesh(new THREE.ShapeGeometry(zig), new THREE.MeshBasicMaterial({ color: '#e6b8ff', side: THREE.DoubleSide })); W.bolt.position.set(0, 1.35, AT); W.bolt.visible = false; W.s.add(W.bolt);
}
function stepShatter(s, dt) {
  const p = W.pins[0], flash = Math.max(0, 1 - Math.abs(s - 0.66) / 0.12), n = [0.68, 1.12, 1.62].filter((t) => s > t).length;
  W.bolt.visible = s > 0.58 && s < 0.78 && Math.sin(s * 120) > -0.4; W.fireL.color.set('#c58bff'); W.fireL.position.set(0.3, 2.2, AT + 1.2); W.fireL.intensity = 40 * flash;
  if (!W.broken) {
    const fear = s < 0.66 ? 0 : 1; pose(p, s, fear * (1 - 0.8 * ease((s - 1.2) / 0.12)), 0.72); W.cracks.forEach((m) => { m.material.opacity = [0, 0.55, 0.8, 1][n]; });
    if (s > 0.8) { // checks himself over: still here?
      const look = ease((s - 0.85) / 0.1) * (1 - ease((s - 1.2) / 0.08)), relief = ease((s - 1.24) / 0.1) * (1 - ease((s - 1.62) / 0.03)), oh = s > 1.62 ? 1 : 0; eyes(p, 0, mix(0, -0.036, look), 1 + 0.25 * (1 - relief) + 0.2 * oh, mix(0.044, 0.024, oh)); p.b.rotation.x = 0.2 * look; p.eyes.forEach((e) => { e.scale.y *= 1 - 0.55 * relief; });
      p.hands.forEach((q, i) => q.position.set((i ? 1 : -1) * mix(0.3, 0.44, relief), mix(0.55 + 0.1 * Math.sin(s * 26 + i * 3), 0.8, relief), 0.26)); p.mouth.scale.set(0.03 + 0.03 * relief, 0.014 + 0.04 * oh, 0.02); if (oh) p.root.position.x += Math.sin(s * 160) * 0.012;
    }
    for (const t of [0.68, 1.12, 1.62]) if (s > t && !W['c' + t]) { W['c' + t] = true; for (let i = 0; i < 12; i++) puff(W.smoke, V(rnd(-0.2, 0.2), rnd(0.4, 1.2), AT + 0.3), V(rnd(-1.5, 1.5), rnd(0, 2), rnd(0, 1.5)), rnd(0.3, 0.6), 0.06, '#ffffff', { g: 7 }); }
    if (s > 1.95) { W.broken = true; W.cracks.forEach((m) => { m.visible = false; }); shatter(shell(p), V(0, 0.55, AT - 0.1), 38, 5.5); p.eyes.forEach((e, i) => { e.scale.setScalar(1.2); drop(e, V((i ? 1 : -1) * rnd(0.4, 0.9), rnd(2.4, 3.2), 1.5), 0.09); }); p.hands.forEach((q, i) => drop(q, V((i ? 1 : -1) * 0.9, 1.2, 0.6), 0.1)); p.b.traverse((m) => { if (m.isMesh) m.visible = false; }); dust(0, AT, 14); }
  }
  tick(dt);
}
const shotShatter = (s) => { const k = ease((s - 0.75) / 0.3), e = ease((s - 1.92) / 0.4); return { p: V(mix(-0.3, 0.2, k), mix(1.2, 1.15, k) + e * 0.35, mix(3.2, 2.5, k) + e * 1.7), t: V(0, mix(1.1, 0.98, k) + e * 0.25, AT), f: 40, sh: 0.06 * Math.max(0, 1 - Math.abs(s - 0.68) / 0.12) + 0.05 * Math.max(0, 1 - Math.abs(s - 2) / 0.14) }; };

// ---------- damage: burnt black, two blinks, and off as ash
function setupAsh() {
  const p = dress(); W.burn = { value: 2.2 }; W.char = { value: 0 };
  p.root.traverse((o) => { if (!o.material || p.eyes.some((e) => e.children.includes(o))) return; const m = o.material = o.material.clone(); m.side = THREE.DoubleSide; m.onBeforeCompile = (q) => {
    q.uniforms.uBurn = W.burn; q.uniforms.uChar = W.char; q.vertexShader = 'varying vec3 vW;\n' + q.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvW=(modelMatrix*vec4(position,1.)).xyz;');
    q.fragmentShader = 'varying vec3 vW;uniform float uBurn,uChar;\nfloat hh(vec3 p){return fract(sin(dot(p,vec3(12.98,78.23,37.71)))*43758.5);}\nfloat nn(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(mix(hh(i),hh(i+vec3(1,0,0)),f.x),mix(hh(i+vec3(0,1,0)),hh(i+vec3(1,1,0)),f.x),f.y),mix(mix(hh(i+vec3(0,0,1)),hh(i+vec3(1,0,1)),f.x),mix(hh(i+vec3(0,1,1)),hh(i+vec3(1,1,1)),f.x),f.y),f.z);}\n' + q.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\nfloat edge=uBurn-vW.y+(nn(vW*13.)-.5)*.5;if(edge<0.)discard;diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.018,.014,.016)+.03*nn(vW*30.),uChar);').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance+=vec3(1.,.28,.03)*2.6*smoothstep(.09,0.,edge)+vec3(1.,.2,.02)*uChar*.55*smoothstep(.66,.8,nn(vW*17.));');
  }; });
  W.pile = mesh(new THREE.SphereGeometry(0.42, 40, 16, 0, TAU, 0, Math.PI / 2), glossy('#3a3436', { roughness: 1, clearcoat: 0 }), V(0, 0, AT), W.s); W.pile.scale.setScalar(0.001);
  const q = W.pile.geometry.attributes.position; for (let i = 0; i < q.count; i++) { const k = 1 + 0.12 * Math.sin(q.getX(i) * 31 + q.getZ(i) * 23); q.setY(i, q.getY(i) * k); } W.pile.geometry.computeVertexNormals(); W.ball.visible = true; W.ball.scale.setScalar(0.55);
}
function stepAsh(s, dt) {
  const p = W.pins[0], t = clamp((s - 0.3) / 0.32), hit = s > 0.62; W.ball.visible = s > 0.3 && !hit; W.ball.position.set(mix(-2.6, 0, t), mix(2.5, 0.95, t), mix(4.5, AT + 0.3, t)); W.fireL.color.set('#ff8a2a');
  if (W.ball.visible) for (let i = 0; i < 9; i++) puff(W.fire, W.ball.position.clone().add(V(rnd(-0.25, 0.25), rnd(-0.25, 0.25), rnd(-0.2, 0.2))), V(rnd(-1.5, 0), rnd(0.2, 2), rnd(0, 2.5)), rnd(0.15, 0.4), rnd(0.3, 0.6), ['#ff3d08', '#ff8a1c', '#ffc04a'][i % 3], { a: 0.45, grow: 0.3 });
  W.fireL.position.copy(hit ? V(0, 1, AT + 0.8) : W.ball.position); W.fireL.intensity = hit ? 45 * Math.exp(-(s - 0.62) * 7) + (s > 1.5 && s < 2.4 ? 5 : 0) : W.ball.visible ? 12 : 0;
  if (hit && !W.boom) { W.boom = true; W.char.value = 1; for (let i = 0; i < 80; i++) { const a = rnd(0, TAU); puff(W.fire, V(0, rnd(0.3, 1.4), AT + 0.2), V(Math.cos(a) * rnd(1, 5), rnd(0, 5), Math.sin(a) * rnd(1, 5)), rnd(0.25, 0.7), rnd(0.3, 0.8), ['#ff3d08', '#ff8a1c', '#ffc04a'][i % 3], { a: 0.5, g: 3, grow: 0.4 }); } for (let i = 0; i < 16; i++) puff(W.smoke, V(rnd(-0.3, 0.3), rnd(0.4, 1.4), AT), V(rnd(-0.4, 0.4), rnd(0.5, 1.4), rnd(-0.2, 0.4)), rnd(0.8, 1.5), 0.5, '#2a2426', { a: 0.4, grow: 2.2 }); }
  const gone = clamp((s - 1.58) / 0.95); W.burn.value = mix(1.95, -0.3, gone);
  pose(p, s, hit ? 0.15 : ease((s - 0.34) / 0.1), 0.45); eyes(p, 0, 0, hit ? 1.12 : 1.25, hit ? 0.04 : 0.03); if (hit) { blink(p, s, [1.0, 1.28]); p.hands.forEach((q, i) => q.position.set((i ? 1 : -1) * 0.42, 0.6, 0.12)); p.b.rotation.z = 0; p.mouth.scale.set(0.035, 0.012, 0.02); if (s < 1.5 && rnd() < 0.5) puff(W.smoke, V(rnd(-0.1, 0.1), 1.55, AT), V(rnd(-0.1, 0.1), rnd(0.5, 1), 0), rnd(0.6, 1), 0.2, '#6a6266', { a: 0.4, grow: 2.4 }); }
  if (gone > 0 && gone < 1) { const y = Math.max(0.05, W.burn.value); for (let i = 0; i < 9; i++) { const a = rnd(0, TAU); puff(W.smoke, V(Math.cos(a) * 0.24, y + rnd(-0.08, 0.1), AT + Math.sin(a) * 0.24), V(rnd(0.5, 2.2), rnd(0.3, 1.4), rnd(-0.6, 0.6)), rnd(0.6, 1.3), rnd(0.04, 0.11), i % 3 ? '#2b2527' : '#8a8084', { a: 0.95 }); } for (let i = 0; i < 3; i++) puff(W.fire, V(rnd(-0.25, 0.25), y, AT + rnd(-0.1, 0.25)), V(rnd(0.3, 1.5), rnd(0.4, 1.6), rnd(-0.3, 0.3)), rnd(0.3, 0.8), 0.06, '#ff8a2a'); }
  W.pile.scale.set(1, 0.55, 1).multiplyScalar(Math.max(0.001, ease((gone - 0.25) / 0.7)));
  if (W.burn.value < 1.28) { // his eyes ride the ash down and have one more look round
    if (!W.fell) { W.fell = s; p.eyes.forEach((e) => W.s.attach(e)); } const f = s - W.fell; p.eyes.forEach((e, i) => { e.scale.setScalar(1.12); e.position.set((i ? 1 : -1) * 0.1, Math.max(0.25 * ease((gone - 0.25) / 0.7) + 0.06, 1.25 - 7 * f * f), AT + 0.12); const lk = Math.sin((s - 2.5) * 5) * 0.034 * ease((s - 2.5) / 0.1); e.userData.p.position.set(lk, 0, 0.062); }); blink(p, s, [2.48, 2.95]);
  }
  tick(dt);
}
const shotAsh = (s) => { const k = ease((s - 0.72) / 0.3), e = ease((s - 1.9) / 0.6); return { p: V(mix(0.6, 0, k), mix(1.3, 1.1, k) + e * 0.05, mix(3.8, 2.4, k) + e * 0.7), t: V(0, mix(1.05, 0.95, k) - e * 0.02, AT), f: 40, sh: 0.08 * Math.max(0, 1 - Math.abs(s - 0.65) / 0.14) }; };

// ---------- shrunk by -X/-X until he pops
const SHRINK = [0.55, 0.85, 1.15, 1.45, 1.95], SIZE = [1, 0.72, 0.5, 0.33, 0.2, 0];
const shrunk = (s) => SHRINK.filter((t) => s >= t).length;
function stepShrink(s, dt) {
  const p = W.pins[0], n = shrunk(s), t = n ? clamp((s - SHRINK[n - 1]) / 0.16) : 1, k = n === 5 ? 0 : mix(SIZE[Math.max(0, n - 1)], SIZE[n], back(t)); W.size = Math.max(0.05, k || 0.2);
  pose(p, s, n ? 0.75 : 0, -9); p.root.visible = n < 5; p.root.scale.setScalar(Math.max(0.01, k)); p.root.position.set(0, 0.75 * k, AT); if (n) { eyes(p, 0, s > SHRINK[n - 1] + 0.14 ? 0.034 : -0.03, 1.2 + 0.08 * n, 0.03); p.b.scale.set(1 + 0.25 * (1 - t), 1 - 0.2 * (1 - t), 1 + 0.25 * (1 - t)); }
  if (n !== (W.n || 0)) { W.n = n; const r = SIZE[n - 1]; for (let i = 0; i < 16; i++) { const a = i / 16 * TAU; puff(n === 5 ? W.fire : W.smoke, V(Math.cos(a) * 0.35 * r, (n === 5 ? 0.15 : 0.7) * r, AT + Math.sin(a) * 0.35 * r), V(Math.cos(a) * 1.6 * r, rnd(-0.2, 0.9) * r, Math.sin(a) * 1.6 * r), 0.45, 0.16 * r + 0.02, n === 5 ? ['#ffd95a', '#ff6ab0', '#8fe9ff'][i % 3] : '#b48cff', { a: 0.9 }); } }
  W.fireL.color.set('#c9a2ff'); W.fireL.position.set(0.5, 1.4, 1); W.fireL.intensity = 4; tick(dt);
}
const shotShrink = (s) => { const n = shrunk(s), a = SIZE[Math.max(0, Math.min(3, n - 1))], b = SIZE[Math.min(4, n)], k = n && n < 5 ? mix(a, b, ease((s - SHRINK[n - 1] - 0.05) / 0.24)) : n === 5 ? 0.2 : 1, e = ease((s - 2.1) / 0.35), z = mix(mix(1, k, 0.86), 1, e); return { p: V(0.3 * z, 0.25 + 0.95 * z, AT + 3.3 * z), t: V(0, 0.98 * mix(k, 1, e) + 0.02, AT), f: 40 }; };

// ---------- deathtouch: the smallest poke
function setupSnake() {
  dress(); const g = glossy('#4fae3a'), y = glossy('#c8e65a'); W.snake = Array.from({ length: 26 }, (_, i) => { const m = mesh(G.small, i % 4 === 3 ? y : g, null, W.s), r = i ? 0.1 * Math.pow(1 - i / 26, 0.55) + 0.015 : 0.135; m.scale.set(r, r * 0.9, r); return m; });
  const h = W.snake[0]; h.scale.set(1, 1, 1); h.geometry = new THREE.SphereGeometry(0.135, 24, 18); for (const k of [-1, 1]) { mesh(G.small, glossy('#ffffff'), V(-0.05, 0.1, k * 0.07), h).scale.setScalar(0.052); mesh(G.small, glossy('#120d18'), V(-0.09, 0.105, k * 0.075), h).scale.setScalar(0.026); } W.tongue = mesh(new THREE.BoxGeometry(0.14, 0.012, 0.03), glossy('#e23b4a'), V(-0.18, -0.02, 0), h);
  const x = glossy('#120d18'); W.xs = W.pins[0].eyes.map((e) => { const q = new THREE.Group(); for (const a of [-1, 1]) mesh(new THREE.BoxGeometry(0.035, 0.15, 0.03), x, V(0, 0, 0.075), q).rotation.z = a * Math.PI / 4; q.visible = false; e.add(q); return q; });
}
function stepSnake(s, dt) {
  const p = W.pins[0], come = ease((s - 0.15) / 0.95), poke = Math.max(0, 1 - Math.abs(s - 1.35) / 0.09), leave = ease((s - 2.5) / 0.9), hx = mix(3.2, 0.62, come) - poke * 0.17 + leave * 0.25;
  W.snake.forEach((m, i) => { const q = i * 0.105, rise = Math.max(0, 1 - q / 0.55) * ease((s - 0.9) / 0.2) * 0.42; m.position.set(hx + q, 0.1 + rise, AT + 0.25 + Math.sin(q * 5 - s * 9 * (1 - ease((s - 1.0) / 0.2))) * 0.13 * Math.min(1, q * 2)); }); W.tongue.visible = Math.sin(s * 17) > 0.2 && poke === 0;
  if (poke > 0.8 && !W.boop) { W.boop = true; for (let i = 0; i < 10; i++) puff(W.fire, V(0.3, 0.55, AT + 0.25), V(rnd(-0.6, 0.8), rnd(0, 1.2), rnd(0, 1)), 0.4, 0.09, '#b6ff5a'); }
  const see = ease((s - 0.8) / 0.12), dead = s > 1.98, f = clamp((s - 2.12) / 0.42), a = f * f * Math.PI / 2, bounce = f >= 1 ? Math.max(0, Math.sin((s - 2.54) * 22)) * Math.exp(-(s - 2.54) * 9) * 0.12 : 0;
  pose(p, s, 0, -9); p.b.rotation.z = -0.07 * poke; eyes(p, 0.03 * see, -0.03 * see, 1 + 0.12 * see); if (s > 1.5 && !dead) { eyes(p, 0, 0, 1); p.eyes.forEach((e) => { e.scale.y = 0.72; }); p.mouth.scale.set(0.055, 0.012, 0.02); } // unimpressed
  if (dead) { p.eyes.forEach((e, i) => { e.userData.p.visible = false; W.xs[i].visible = true; }); p.hands.forEach((q, i) => q.position.set((i ? 1 : -1) * 0.36, 0.5, 0.05)); p.mouth.scale.set(0.05, 0.014, 0.02); p.b.scale.set(1, 1, 1); p.b.rotation.z = 0; }
  p.root.rotation.set(0, 0, a - bounce); p.root.position.set(-Math.sin(a) * 0.75, Math.max(0.29, Math.cos(a) * 0.75) + bounce * 0.4, AT); if (f >= 1 && !W.fell) { W.fell = true; dust(-0.9, AT, 18); }
  W.fireL.color.set('#c8ff9a'); W.fireL.position.set(1, 1.6, 1.4); W.fireL.intensity = 4; tick(dt);
}
const shotSnake = (s) => { const k = ease((s - 0.3) / 0.5), e = ease((s - 2.05) / 0.45), c = ease((s - 1.0) / 0.25) * (1 - ease((s - 1.6) / 0.2)); return { p: V(mix(0, 0.45, k) - e * 0.5, mix(1.15, 1.05, k) + e * 0.2, mix(2.6, 3.1, k) - c * 0.55 + e * 0.5), t: V(mix(0, 0.35, k) - e * 0.7, mix(1, 0.85, k) - c * 0.12, AT), f: 40, sh: 0.03 * Math.max(0, 1 - Math.abs(s - 2.56) / 0.12) }; };

// ---------- indestructible: the ball is the one that breaks
function setupWall() {
  dress(); W.ball.visible = true; const g = W.shades = new THREE.Group(), m = glossy('#0d0b12', { roughness: 0.05 }); for (const k of [-1, 1]) mesh(new THREE.CapsuleGeometry(0.07, 0.05, 6, 16), m, V(k * 0.1, 0, 0), g).rotation.z = Math.PI / 2; mesh(new THREE.BoxGeometry(0.1, 0.02, 0.03), m, V(0, 0.03, 0), g); W.pins[0].b.add(g);
}
function stepWall(s, dt) {
  const p = W.pins[0], z = mix(13, AT + 0.8, clamp((s - 0.15) / 0.95)), hit = s > 1.1; if (!W.broken) { W.ball.position.set(0, 0.52, z); W.ball.rotation.x = z / 0.52; W.fireL.color.set('#ff8a2a'); W.fireL.position.set(0, 1.1, z); W.fireL.intensity = 13;
    for (let i = 0; i < 8; i++) puff(W.fire, V(rnd(-0.45, 0.45), rnd(0.1, 1), z + rnd(0, 0.4)), V(rnd(-0.5, 0.5), rnd(0.4, 2), rnd(1, 5)), rnd(0.2, 0.45), rnd(0.3, 0.6), ['#ff3d08', '#ff8a1c', '#d92004'][i % 3], { a: 0.35, grow: 0.3 }); }
  if (hit && !W.broken) { W.broken = true; W.ball.children.forEach((m) => { m.visible = m === W.bm; }); shatter([W.bm], V(0, 0.5, AT + 0.2), 34, 6.5); for (let i = 0; i < 60; i++) { const a = rnd(0, TAU); puff(W.fire, V(0, 0.6, AT + 0.35), V(Math.cos(a) * rnd(1, 6), Math.sin(a) * rnd(0, 6), rnd(0, 3)), rnd(0.2, 0.7), rnd(0.1, 0.35), i % 2 ? '#ffd95a' : '#ffffff', { g: 5 }); } }
  if (hit) W.fireL.intensity = 40 * Math.exp(-(s - 1.1) * 8);
  pose(p, s, 0, -9); p.b.rotation.z = 0; const bored = 1 - ease((s - 1.95) / 0.1); eyes(p, 0.03 * Math.sin(s * 1.5), 0, 1); p.eyes.forEach((e) => { e.scale.y = 0.6; }); blink(p, s, [0.6]); p.mouth.scale.set(0.05, 0.012, 0.02);
  if (s > 1.35 && s < 1.8) { p.hands[1].position.set(0.2, 0.62 + 0.05 * Math.sin(s * 34), 0.38); eyes(p, 0.02, -0.03, 1); } // brushes off the dust
  const dn = clamp((s - 1.72) / 0.28); W.shades.visible = s > 1.72; W.shades.position.set(0, mix(3.2, 1.25, dn * dn) + (dn >= 1 ? Math.max(0, Math.sin((s - 2) * 20)) * Math.exp(-(s - 2) * 9) * 0.05 : 0), 0.29); if (!bored) { p.hands.forEach((q, i) => q.position.set((i ? 1 : -1) * 0.36, 0.52, 0.2)); p.b.rotation.z = 0.06; }
  tick(dt);
}
const shotWall = (s) => { const k = ease((s - 0.2) / 0.8), e = ease((s - 1.5) / 0.4); return { p: V(mix(-1.2, -1.9, k) + e * 1.6, mix(1.1, 1.0, k) + e * 0.1, mix(2.2, 3.1, k) - e * 0.4), t: V(0, mix(1.05, 0.9, k) + e * 0.28, AT + 0.2), f: 42, sh: 0.08 * Math.max(0, 1 - Math.abs(s - 1.12) / 0.14) }; };

// ---------- a board wipe: the sweeper bar takes the lot
function setupSweep() {
  W.ball.visible = false; const cols = ['W', 'U', 'B', 'R', 'G']; W.pins.forEach((p, i) => { p.hat.removeFromParent(); p.b.children.filter((m) => m.geometry === G.beard).forEach((m) => { m.visible = false; }); if (p.wand) p.wand.visible = false; dressPin(p, W.pictures.length ? W.pictures[i % W.pictures.length] : null, cols[i % 5]); });
  const stripes = canvas(1024, 128, (g, w, h) => { g.fillStyle = '#ffd02e'; g.fillRect(0, 0, w, h); g.fillStyle = '#17131c'; for (let x = -h; x < w; x += 96) { g.beginPath(); g.moveTo(x, h); g.lineTo(x + 48, h); g.lineTo(x + 48 + h, 0); g.lineTo(x + h, 0); g.fill(); } }), b = W.bar = new THREE.Group(); mesh(new THREE.BoxGeometry(4.3, 0.55, 0.14), glossy('#ffffff', { map: stripes }), V(0, 0.42, 0), b); for (const k of [-1, 1]) mesh(new THREE.CylinderGeometry(0.06, 0.06, 6, 14), glossy('#c9d2e0', { metalness: 0.8 }), V(k * 1.9, 3.5, 0), b); W.s.add(b);
}
function stepSweep(s, dt) {
  const down = clamp((s - 0.6) / 0.22), go = clamp((s - 1.15) / 1.25), z = mix(0.75, -5.4, go * go * (1.6 - 0.6 * go)), up = ease((s - 2.6) / 0.3); W.bar.position.set(0, mix(5, 0, down * down) + up * 5, z); if (down >= 1 && !W.thud) { W.thud = true; dust(-1.2, 0.8, 16); dust(1.2, 0.8, 16); }
  for (const p of W.pins) {
    const h = p.home, front = z - 0.34;
    if (!p.loose) { const fear = ease((s - 0.5) / 0.2); if (!p.n && front < 0) { h.z = front; pose(p, s, 1, -9); p.b.rotation.x = 0.35; p.hands.forEach((q, i) => q.position.set((i ? 1 : -1) * 0.3, 0.55, 0.36)); eyes(p, 0, 0, 1.35, 0.026); if (z < -2) { p.loose = true; p.v.set(0.4, 1.5, -5); p.w.set(-6, 1, 1); } } else pose(p, s, fear, 0.78); if (p.n && front < h.z) { p.loose = true; p.v.set(h.x * 0.5 + rnd(-0.6, 0.6), rnd(0.8, 2.6), -rnd(3.5, 5.5)); p.w.set(-rnd(3, 7), rnd(-3, 3), rnd(-4, 4)); } }
    if (p.loose) { tumble(p, dt); if (p.root.position.z > front && z > -4.8) { p.root.position.z = front; p.v.z = Math.min(p.v.z, -4.2); } p.eyes.forEach((e) => e.scale.setScalar(1.35)); }
  }
  tick(dt);
}
const shotSweep = (s) => { const k = ease((s - 0.45) / 0.5), e = ease((s - 1.3) / 1); return { p: V(mix(-0.9, -2.3, k) + e * 1.6, mix(1.2, 1.7, k) + e * 0.5, mix(3.4, 4.4, k)), t: V(0, mix(1, 0.85, k) + e * 0.25, -1.2 - e * 0.6), f: 44, sh: 0.05 * Math.max(0, 1 - Math.abs(s - 0.83) / 0.12) }; };

Object.assign(SCENES, {
  exile: { small: true, word: 'KICKED OUT!', text: 2.3, end: 3.75, step: stepKick, shot: shotKick, setup: setupKick,
    cues: [[0.57, (t) => { noise(t, 0.3, 150, 1, 1, 'lowpass'); tone(t, 80, 0.3, 0.5, 'sine', 40); }], [0.95, (t) => { noise(t, 0.05, 500, 3, 0.6); noise(t + 0.13, 0.05, 500, 3, 0.6); }], [1.53, (t) => { noise(t, 0.15, 700, 1, 1); boing(t, 180, 0.3); tone(t, 600, 0.45, 0.14, 'sine', 1500); }], [1.89, (t) => { noise(t, 0.2, 320, 1, 1); [0.28, 0.56, 0.84].forEach((d, i) => noise(t + d, 0.06, 420, 3, 0.35 - i * 0.1)); }]] },
  destroy: { small: true, word: 'SHATTERED!', text: 2.3, end: 3.8, step: stepShatter, shot: shotShatter, setup: setupShatter,
    cues: [[0.62, (t) => { noise(t, 0.5, 1800, 0.7, 1, 'bandpass', 200); tone(t, 90, 0.4, 0.4, 'sawtooth', 40); }], [1.12, (t) => noise(t, 0.06, 2600, 6, 0.9)], [1.62, (t) => { noise(t, 0.05, 3000, 6, 0.9); noise(t + 0.09, 0.05, 2400, 6, 0.9); }], [1.95, (t) => { for (let i = 0; i < 26; i++) { const d = Math.pow(Math.random(), 1.6) * 0.8; tone(t + d, 1800 + Math.random() * 3200, 0.12, 0.1 * (1 - d), 'sine'); noise(t + d, 0.05, 3500 + Math.random() * 2500, 6, 0.5 * (1 - d)); } }]] },
  damage: { small: true, word: 'DUSTED!', text: 2.75, end: 4.1, step: stepAsh, shot: shotAsh, setup: setupAsh,
    cues: [[0.3, (t) => noise(t, 0.35, 300, 1, 0.5, 'bandpass', 1200)], [0.62, (t) => { noise(t, 0.7, 260, 0.8, 1, 'lowpass'); tone(t, 110, 0.4, 0.4, 'sine', 40); }], [1.0, (t) => { plop(t, 700); plop(t + 0.28, 700); }], [1.58, (t) => noise(t, 1, 2400, 0.8, 0.35, 'bandpass', 700)], [2.48, (t) => { plop(t, 900); plop(t + 0.47, 900); }]] },
  shrink: { small: true, word: 'POP!', text: 2.15, end: 3.5, step: stepShrink, shot: shotShrink, setup: dress, label: 'toughness', tally: (s) => (s < 2.1 ? [Math.max(0, 5 - shrunk(s)), 0] : null),
    cues: [...[0, 1, 2, 3].map((i) => [SHRINK[i], (t) => tone(t, 500 + i * 260, 0.16, 0.16, 'sine', 300 + i * 200)]), [1.95, (t) => { plop(t, 900); noise(t, 0.05, 2500, 2, 0.8); }]] },
  deathtouch: { small: true, word: 'BOOP!', text: 2.75, end: 4.1, step: stepSnake, shot: shotSnake, setup: setupSnake,
    cues: [[0.2, (t) => { for (let i = 0; i < 6; i++) noise(t + i * 0.15, 0.13, 4200, 3, 0.14); }], [1.33, (t) => boing(t, 640, 0.2)], [1.98, (t) => tone(t, 300, 0.12, 0.25, 'square', 280)], [2.12, (t) => tone(t, 700, 0.4, 0.1, 'sine', 160)], [2.54, (t) => { noise(t, 0.12, 900, 4, 1); tone(t, 140, 0.2, 0.4, 'sine', 60); }]] },
  indestructible: { small: true, word: 'NOT TODAY!', text: 2.15, end: 3.7, step: stepWall, shot: shotWall, setup: setupWall,
    cues: [[0.15, (t) => noise(t, 0.95, 140, 1, 0.8, 'lowpass', 420)], [1.1, (t) => { tone(t, 1400, 0.9, 0.2, 'triangle', 1380); tone(t, 2100, 0.7, 0.1, 'sine'); for (let i = 0; i < 18; i++) noise(t + Math.random() * 0.5, 0.07, 1200 + Math.random() * 2000, 6, 0.6); }], [2.0, (t) => { noise(t, 0.04, 2500, 4, 0.7); [392, 494, 587].forEach((f, i) => tone(t + 0.12 + i * 0.09, f, 0.35, 0.1, 'square')); }]] },
  wipe: { small: true, rack: true, word: 'CLEAN SWEEP!', text: 2.5, end: 4, step: stepSweep, shot: shotSweep, setup: setupSweep,
    cues: [[0.8, (t) => { noise(t, 0.2, 300, 1, 1); tone(t, 100, 0.25, 0.4, 'sine', 50); }], [1.15, (t) => { noise(t, 1.2, 240, 1, 0.4, 'lowpass', 600); for (let i = 0; i < 26; i++) { const d = 0.1 + Math.random() * 1; noise(t + d, 0.08, 900 + Math.random() * 1500, 7, 0.6); } }]] },

  saucer: { small: true, word: 'ABDUCTED!', text: 2.75, end: 4.1, step: stepUfo, shot: shotUfo, setup: setupUfo,
    cues: [[0.5, (t) => { for (let i = 0; i < 9; i++) tone(t + i * 0.24, i % 2 ? 620 : 480, 0.24, 0.07, 'sine', i % 2 ? 480 : 620); }], [1.05, (t) => tone(t, 180, 1.3, 0.16, 'sawtooth', 900)], [2.32, (t) => plop(t, 500)], [2.62, (t) => tone(t, 500, 0.45, 0.2, 'sine', 3200)], [2.75, (t) => boing(t, 330)]] },
  sacrifice: { small: true, floor: 'trapdoor', word: 'SACRIFICED!', text: 2.6, end: 3.95, step: stepTrap, shot: shotTrap, setup: setupTrap,
    cues: [[0.62, (t) => { noise(t, 0.06, 1500, 3, 0.8); noise(t + 0.12, 0.14, 260, 2, 0.9); }], [1.45, (t) => { boing(t, 700, 0.07); boing(t + 0.16, 700, 0.07); }], [1.93, (t) => tone(t, 1500, 0.5, 0.16, 'sine', 180)], [2.5, (t) => { noise(t, 0.2, 200, 1, 1); tone(t, 90, 0.25, 0.5, 'sine', 45); }]] },
  loyalty: { small: true, word: 'SO LONG!', text: 3.12, end: 4.5, step: stepWalker, shot: shotWalker, setup: setupWalker, label: 'loyalty', tally: (s) => (s < 1.1 ? [loyal(s), [0.3, 0.55, 0.8].reduce((m, t) => (s >= t ? Math.max(m, 1 - (s - t) / 0.14) : m), 0)] : null),
    cues: [[0.3, (t) => noise(t, 0.1, 900, 3, 0.8)], [0.55, (t) => noise(t, 0.1, 800, 3, 0.8)], [0.8, (t) => { noise(t, 0.12, 600, 3, 0.9); tone(t, 500, 0.35, 0.12, 'triangle', 160); }], [1.1, (t) => tone(t, 200, 0.5, 0.16, 'sine', 900)], [1.66, (t) => boing(t, 300)], [1.98, (t) => { noise(t, 0.08, 1200, 4, 0.9); tone(t, 260, 0.12, 0.3, 'square', 180); }], [2.2, (t) => { for (let i = 0; i < 5; i++) tone(t + i * 0.13, 420 + (i % 2) * 90, 0.09, 0.1, 'square', 380); }], [2.86, (t) => plop(t, 260)]] },
});

// ---------- when to play one. They're meant to be a rare treat: only for a big creature, a commander, a planeswalker or a
// huge board wipe, then only if the dice say so, never twice in a game, and not one you've seen lately.
export const RARE = { power: 7, wipe: 8, chance: 0.1, wipeChance: 0.35, saucer: 0.15 }; // about three chances a game, so one of these every five or six games
const SAY = { exile: 'was exiled', saucer: 'was exiled', destroy: 'was destroyed', damage: 'took lethal damage', sacrifice: 'was sacrificed', shrink: 'ran out of toughness', deathtouch: 'was killed by deathtouch', loyalty: 'is out of loyalty', indestructible: 'is indestructible' };
// what a batch of departures is worth showing, or null (dice aside)
export function pickMoment(batch, still, roll = Math.random) {
  const real = batch.filter((x) => (x.how === 'indestructible') === !!still(x)), gone = real.filter((x) => x.how !== 'indestructible' && !x.walker);
  if (gone.length >= RARE.wipe) return { kind: 'wipe', items: gone, sub: `${gone.length} creatures ${gone.every((x) => x.how === 'exile') ? 'were exiled' : 'died'}` };
  const big = real.filter((x) => x.commander || x.walker || x.power >= RARE.power);
  if (!big.length) return null;
  const x = big[Math.floor(roll() * big.length)], kind = x.how === 'exile' && roll() < RARE.saucer ? 'saucer' : x.how;
  return SCENES[kind] ? { kind, items: [x], sub: `${x.name} ${SAY[kind]}` } : null;
}
const SEEN = 'edhpt:moments', img = (x) => { const d = DB[x.def], f = d && (d.faces[x.face] || d.faces[0]); return (f && f.img) || (d && d.faces[0].img) || ''; };
export function watchMoments(state) {
  farewell.on = true;
  if (!farewell.list.length) return;
  const batch = farewell.list.splice(0);
  if (state.hadMoment || !knockoutSettings().creatures || !canPlay() || state.winner || state.phase !== 'play') return;
  const m = pickMoment(batch, (x) => (state.cards[x.iid] || {}).zone === 'battlefield');
  if (!m || Math.random() >= (m.kind === 'wipe' ? RARE.wipeChance : RARE.chance)) return;
  let seen = []; try { seen = JSON.parse(localStorage.getItem(SEEN) || '[]'); } catch (e) { /* private mode */ }
  if (seen.includes(m.kind)) return;
  try { localStorage.setItem(SEEN, JSON.stringify([m.kind, ...seen].slice(0, 2))); } catch (e) { /* private mode */ }
  state.hadMoment = true;
  const x = m.items[0], arts = m.kind === 'wipe' ? [...new Set(m.items.map(img))].slice(0, 10) : null;
  playKnockout({ out: [x.ctl], by: state.active, sub: m.sub, kind: m.kind, art: arts ? '' : img(x), info: { colors: x.colors, commander: x.commander, arts } });
}
