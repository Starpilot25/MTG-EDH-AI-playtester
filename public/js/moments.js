// Creatures and planeswalkers leaving the table: short scenes with one pin that wears the card's art, on a small screen
// in the middle of the table. They use the alley, the players' colours and the helpers from knockout.js.
import { THREE, V, G, W, SCENES, HOLE, HOLE_AT, clamp, ease, mix, back, rnd, canvas, star, mesh, puff, flow, tumble, pose, dust, noise, tone, boing, plop, makeCrown, playKnockout, canPlay, knockoutSettings } from './knockout.js';
import { DB } from './data.js';
import { farewell, seats, seatNameCap } from './state.js';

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

// ---------- milestones and other big moments, with more than one pin where the joke needs it (rack: ten to work with)
const strip = (p) => { p.hat.removeFromParent(); p.b.children.filter((m) => m.geometry === G.beard).forEach((m) => { m.visible = false; }); if (p.wand) p.wand.visible = false; };
const only = (n) => { W.ball.visible = false; W.pins.forEach((p, i) => { strip(p); p.root.visible = i < n; }); };
const gloves = (p, x, y, z) => p.hands.forEach((q, i) => q.position.set((i ? 1 : -1) * x, y, z));
function goggles(p) { const g = new THREE.Group(), rim = glossy('#b9322a'), lens = glossy('#9fe8ff', { roughness: 0.03, transparent: true, opacity: 0.45 }); for (const k of [-1, 1]) { mesh(new THREE.TorusGeometry(0.095, 0.022, 10, 26), rim, V(k * 0.095, 0, 0), g); mesh(new THREE.CircleGeometry(0.095, 24), lens, V(k * 0.095, 0, 0.004), g).castShadow = false; } g.position.set(0, 1.25, 0.285); mesh(new THREE.TorusGeometry(0.212, 0.018, 8, 36), rim, V(0, 1.25, 0), p.b).rotation.x = Math.PI / 2; p.b.add(g); return g; }

// max speed: a rocket on a bowling ball
const GEAR = [0.35, 0.75, 1.15, 1.6], gear = (s) => GEAR.filter((t) => s >= t).length;
function setupSpeed() {
  only(9); const p = W.pins[0]; dressPin(p, W.pictures[0] || W.picture, W.info.colors, W.info.commander); goggles(p); W.ball.visible = true;
  W.pins.slice(1, 9).forEach((q, i) => { q.home.set((i % 2 ? 1 : -1) * 1.45, 0.75, -0.2 - Math.floor(i / 2) * 1.15); });
  const r = W.rocket = new THREE.Group(), red = glossy(W.L.stars[1]), white = glossy('#fff6e6'), dark = glossy('#2a2430', { metalness: 0.6 });
  for (const k of [-1, 1]) { const one = new THREE.Group(); one.position.set(k * 0.62, 0.62, 0.05); mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.85, 24), white, null, one).rotation.x = Math.PI / 2; const nose = mesh(new THREE.ConeGeometry(0.15, 0.34, 24), red, V(0, 0, -0.59), one); nose.rotation.x = -Math.PI / 2; mesh(new THREE.CylinderGeometry(0.1, 0.16, 0.16, 20), dark, V(0, 0, 0.5), one).rotation.x = Math.PI / 2; for (let f = 0; f < 3; f++) { const fin = mesh(new THREE.BoxGeometry(0.03, 0.24, 0.26), red, null, one), a = f / 3 * TAU; fin.position.set(Math.sin(a) * 0.2, Math.cos(a) * 0.2, 0.32); fin.rotation.z = -a; } r.add(one); }
  mesh(new THREE.TorusGeometry(0.54, 0.035, 10, 40), dark, V(0, 0.52, 0), r); W.s.add(r);
}
function stepSpeed(s, dt) {
  const n = gear(s), go = Math.max(0, s - 1.98), z = 5 - 34 * go * go - 9 * go, p = W.pins[0], shake = n * 0.006 + (n === 4 ? 0.014 : 0), jx = Math.sin(s * 97) * shake, jy = Math.abs(Math.sin(s * 83)) * shake, kick = n ? Math.max(0, 1 - (s - GEAR[n - 1]) / 0.18) : 0;
  W.ball.visible = W.rocket.visible = p.root.visible = z > -7; W.ball.position.set(jx, 0.52 + jy, z); W.ball.rotation.x = go ? z / 0.52 : -s * n * n * 1.4; W.rocket.position.set(jx, jy, z);
  pose(p, s, 0, -9); p.root.position.set(jx, 1.79 + jy, z); p.b.rotation.set(-0.1 - 0.12 * kick + (go ? 0.35 : 0), s < 1.98 ? 0.5 : 0, 0); eyes(p, 0, 0, 1 + 0.05 * n, mix(0.044, 0.028, n / 4)); p.b.scale.set(1, 1, 1); gloves(p, 0.36, 0.5, 0.2); p.mouth.scale.set(0.05, 0.012 + 0.012 * n, 0.02);
  if (n && z > -7) for (const k of [-1, 1]) for (let i = 0; i < 2 + n; i++) puff(W.fire, V(k * 0.62 + jx, 0.62, z + 0.62), V(rnd(-0.25, 0.25), rnd(-0.2, 0.3), rnd(1, 1.6) * (1 + n)), rnd(0.1, 0.2) + 0.03 * n, rnd(0.16, 0.26) + 0.05 * n, n === 4 ? ['#0c3cff', '#1f7bff', '#4fb4ff'][i % 3] : ['#ff5a0c', '#ffb52e', '#ff3408'][i % 3], { a: n === 4 ? 0.2 : 0.32, grow: 0.3 });
  if (go && z > -4.7) for (const k of [-1, 1]) for (let i = 0; i < 9; i++) puff(W.fire, V(k * 0.35 + rnd(-0.05, 0.05), 0.05, z + rnd(0, 2.6)), V(0, rnd(0.2, 1), 0), rnd(0.9, 2), rnd(0.12, 0.26), ['#ff4a0c', '#ff8a1e', '#ff3408'][i % 3], { a: 0.38 });
  W.fireL.color.set(n === 4 ? '#6fb8ff' : '#ff8a2a'); W.fireL.position.set(0, 0.9, z + 1.3); W.fireL.intensity = n * 6 * (z > -6 ? 1 : 0);
  W.pins.slice(1, 9).forEach((q) => { // the ones he goes past
    const past = z < q.home.z, t0 = past ? (q.t0 = q.t0 || s) : 0, k = past ? Math.exp(-(s - t0) * 1.5) : 0; pose(q, s, past ? 0.3 : ease((s - 1.7) / 0.2) * 0.8, -9); if (!past) { eyes(q, 0, 0, 1.15); return; } q.turn = (q.turn || 0) + k * 34 * dt * (q.home.x > 0 ? 1 : -1); q.b.rotation.set(Math.sin(s * 11) * 0.14 * k, q.turn, Math.cos(s * 11) * 0.14 * k); q.eyes.forEach((e, i) => { const a = s * 15 + i * 2; e.scale.setScalar(1.25); e.userData.p.position.set(Math.cos(a) * 0.034, Math.sin(a) * 0.034, 0.062); }); });
  tick(dt);
}
const shotSpeed = (s) => { if (s < 1.98) { const k = ease(s / 1.9); return { p: V(mix(3.1, 2.3, k), mix(1.3, 1.15, k), mix(7.6, 7.3, k)), t: V(0, 1.2, 5), f: 40, sh: 0.012 * gear(s) }; } const k = ease((s - 2.0) / 0.3), e = ease((s - 2.4) / 1.2); return { p: V(mix(1.4, 0, k), mix(1.3, 1.9, k) + e * 0.3, mix(7.4, 6.4, k) - e * 1.4), t: V(0, mix(1.2, 1, k) + e * 0.45, mix(4, -1.4, k)), f: mix(48, 52, k), sh: 0.09 * Math.max(0, 1 - Math.abs(s - 2.1) / 0.3) }; };

// meld: two pins become one big one
function setupMeld() {
  only(3); const [big, a, b] = W.pins, pic = W.pictures; dressPin(big, pic[2] || W.picture, W.info.colors, W.info.commander); dressPin(a, pic[0], (W.info.pair || [])[0]); dressPin(b, pic[1], (W.info.pair || [])[1]); big.home.set(0, 0.75, AT); big.root.visible = false;
  big.more = big.eyes.map((e, i) => { const c = new THREE.Group(); e.children.forEach((m) => { const q = m.clone(); c.add(q); if (m === e.userData.p) c.pupil = q; }); c.position.set((i ? 1 : -1) * 0.105, 1.385, 0.17); big.b.add(c); return c; }); big.eyes.forEach((e, i) => e.position.set((i ? 1 : -1) * 0.115, 1.19, 0.19)); [...big.eyes, ...big.more].forEach((e) => mesh(new THREE.TorusGeometry(0.086, 0.011, 8, 30), glossy('#2a2430'), V(0, 0, 0.012), e)); big.mouth.position.y = 1.04; big.brows.forEach((q) => { q.visible = false; }); big.spare = big.hands.map((q, i) => { const m = q.clone(); m.position.set((i ? 1 : -1) * 0.5, 0.98, 0.08); big.b.add(m); return m; });
}
function stepMeld(s, dt) {
  const [big, a, b] = W.pins, back2 = ease((s - 0.72) / 0.3), rush = clamp((s - 1.05) / 0.26), met = s > 1.31;
  [a, b].forEach((p, i) => { const k = i ? 1 : -1; p.root.visible = !met; p.home.set(k * (0.95 + 0.4 * back2 - rush * rush * 1.33), 0.75, AT); pose(p, s, 0, -9); const look = ease((s - 0.25) / 0.15); p.b.rotation.y = -k * 1.0 * look; p.b.rotation.z = k * (-0.16 * back2 + 0.36 * rush); eyes(p, 0, 0, 1 + 0.12 * look); p.mouth.scale.set(0.055, 0.02 + 0.03 * rush, 0.02); const hop = s > 0.42 && s < 0.7 ? Math.abs(Math.sin((s - 0.42) * 22)) * 0.09 : 0; p.root.position.y += hop; if (back2 > 0) gloves(p, 0.3, 0.75, 0.3); });
  W.fireL.color.set('#fff0c0'); W.fireL.position.set(0, 1.2, AT + 1); W.fireL.intensity = met ? 60 * Math.exp(-(s - 1.31) * 7) : 0;
  if (met && !W.done) { W.done = true; dust(0, AT, 30); for (let i = 0; i < 90; i++) { const q = rnd(0, TAU); puff(W.fire, V(0, rnd(0.3, 1.4), AT), V(Math.cos(q) * rnd(1, 6), rnd(-1, 5), Math.sin(q) * rnd(1, 6)), rnd(0.3, 0.8), rnd(0.1, 0.4), ['#ffffff', '#ffd95a', '#8fe9ff'][i % 3], { g: 3 }); } }
  big.root.visible = met; if (met) {
    const t = s - 1.31, grow = back(t / 0.34), wob = Math.exp(-t * 3.4) * Math.sin(t * 24) * 0.22; pose(big, s, 0, -9); big.root.scale.setScalar(Math.max(0.05, 1.5 * grow)); big.root.position.set(0, 0.75 * 1.5 * grow, AT); big.b.scale.set(1 + wob, 1 - wob, 1 + wob);
    const lost = 1 - ease((s - 2.0) / 0.15), dir = [[-1, 0.5], [1, -0.6], [0.6, 1], [-0.7, -1]]; [...big.eyes, ...big.more].forEach((e, i) => { const u = i < 2 ? e.userData.p : e.pupil, sw = Math.sin(s * 9 + i * 1.7) * 0.4; u.position.set((dir[i][0] * 0.03 + sw * 0.01) * lost + (i % 2 ? -0.022 : 0.022) * (1 - lost) * (s < 2.35 ? 1 : 0), dir[i][1] * 0.026 * lost, 0.062); });  const shut = Math.max(0, 1 - Math.abs(s - 2.38) / 0.06); [...big.eyes, ...big.more].forEach((e, i) => { e.scale.setScalar(i < 2 ? 1.2 : 1.05); e.scale.y *= 1 - 0.92 * shut; });
    gloves(big, 0.46, 0.6 + 0.04 * Math.sin(s * 7), 0.12); big.spare.forEach((q, i) => { q.position.y = 0.98 + 0.05 * Math.sin(s * 8 + i * 2); });
  }
  tick(dt);
}
const shotMeld = (s) => { const k = ease((s - 1.28) / 0.35); return { p: V(0, mix(1.15, 1.35, k), mix(3.5, 4.4, k)), t: V(0, mix(0.95, 1.4, k), AT), f: 42, sh: 0.1 * Math.max(0, 1 - Math.abs(s - 1.34) / 0.16) }; };

// the Ring: he has to have it, nobody else may touch it, and then it has him
function setupRing() {
  only(2); const [p, q] = W.pins; dressPin(p, W.pictures[0] || W.picture, W.info.colors); dressPin(q, W.pictures[1], (W.info.pair || [])[1]); p.home.set(-0.5, 0.75, AT); q.home.set(1.05, 0.75, AT);
  const r = W.ring = new THREE.Group(); W.gold = glossy('#ffc43a', { metalness: 0.9, roughness: 0.12, envMapIntensity: W.L.env * 1.6, emissive: '#ff7a1a', emissiveIntensity: 0.12 }); mesh(new THREE.TorusGeometry(0.245, 0.045, 18, 60), W.gold, null, r).rotation.x = Math.PI / 2; W.s.add(r);
  const own = (o) => o.traverse((m) => { if (m.material) { m.material = m.material.clone(); m.material.transparent = true; } });
  W.fade = p.b.children.filter((m) => !p.eyes.includes(m) && !p.brows.includes(m) && !p.hands.includes(m) && m !== p.mouth && m.visible); W.fade.forEach(own);
  W.greed = p.eyes.map((e) => { const g = mesh(new THREE.TorusGeometry(0.04, 0.012, 10, 28), new THREE.MeshBasicMaterial({ color: '#ffb52e' }), V(0, 0, 0.012), e.userData.p); g.castShadow = false; return g; });
}
function stepRing(s, dt) {
  const [p, q] = W.pins, fall = ease(s / 0.55), snatch = ease((s - 0.8) / 0.14), guard = ease((s - 1.0) / 0.16), shove = clamp((s - 1.5) / 0.5), lust = ease((s - 1.72) / 0.25), on = ease((s - 2.95) / 0.2), gone = ease((s - 3.15) / 0.3), sneak = clamp((s - 4.0) / 1.0), want = ease((s - 0.3) / 0.15);
  const x = -0.5 + 0.5 * lust, push = Math.max(0, 1 - Math.abs(s - 1.52) / 0.1), shiver = lust * (1 - on) * Math.sin(s * 70) * 0.008;
  // him
  pose(p, s, 0, -9); const hop = sneak > 0 && sneak < 1 ? Math.abs(Math.sin((s - 4) * 12)) * 0.07 : 0; p.root.position.set(x + 0.32 * snatch * (1 - guard) + 0.4 * push - sneak * 1.9 + shiver, 0.75 + hop, AT);
  p.b.rotation.set(0.12 * guard * (1 - lust) + 0.07 * lust * (1 - on), 0.75 * want * (1 - guard) - 0.55 * guard * (1 - lust) - 0.85 * ease((s - 3.95) / 0.1), -0.22 * snatch * (1 - guard) - 0.25 * push);
  const dart = Math.sin((s - 3.45) * 9) * ease((s - 3.45) / 0.1) * (1 - ease((s - 3.9) / 0.1)); eyes(p, 0.034 * guard * (1 - lust) + 0.034 * dart, 0.02 * want * (1 - snatch) - 0.03 * lust * (1 - on), 1 + 0.2 * want + 0.18 * lust * (1 - gone)); W.greed.forEach((g) => { g.scale.setScalar(Math.max(0.001, lust * (1 - 0.35 * gone) * (1 + 0.12 * Math.sin(s * 14)))); });
  p.mouth.visible = gone < 0.5; p.mouth.scale.set(0.05 + 0.035 * lust, 0.03 + 0.014 * lust, 0.02); p.brows.forEach((b, i) => { b.rotation.z = Math.PI / 2 + (i ? 1 : -1) * 0.45 * Math.max(guard * (1 - lust), lust * 0.7) * (1 - gone); });
  // the ring: down from above, into his gloves, over his head
  const held = p.b.localToWorld(V(0, 0.83, 0.42)), free = V(0.3, mix(4, 1.0, fall) + Math.sin(s * 5) * 0.03, AT + 0.35), body = p.b.localToWorld(V(0, 0.97, 0)), over = Math.sin(on * Math.PI) * 0.85; W.ring.position.lerpVectors(free, held, snatch).lerp(body, on); W.ring.position.y += over; W.ring.rotation.set(Math.PI / 2 * (1 - on) * (0.8 + 0.2 * snatch), 0, (1 - snatch) * s * 4 + 0.25 * Math.sin(s * 6) * lust * (1 - on));
  if (snatch > 0 && on < 1) { const rub = Math.sin(s * 13) * 0.09 * lust; gloves(p, 0.25, 0.83, 0.42); p.hands[1].position.y += rub; p.hands[1].position.x -= 0.05 * lust; if (on > 0) gloves(p, 0.3, mix(0.83, 1.3, Math.sin(on * Math.PI)), 0.3); } else if (gone > 0) { const w = sneak > 0 ? Math.sin(s * 12) * 0.12 : 0.03 * Math.sin(s * 5); p.hands.forEach((h, i) => h.position.set((i ? 1 : -1) * 0.38, 0.72 + (i ? w : -w), 0.16)); } else gloves(p, 0.36, 0.7 + 0.25 * want, 0.3);
  W.fade.forEach((o) => o.traverse((m) => { if (m.material) { m.material.opacity = 1 - gone; m.visible = gone < 1; } }));
  // the other one, who only wanted a look
  const back2 = ease((s - 3.55) / 0.35), reach = ease((s - 1.12) / 0.15) * (1 - ease((s - 1.5) / 0.05)), out = 1 - (1 - shove) * (1 - shove), qx = 1.05 - 0.35 * reach + out * 2.6 - 2.15 * back2; pose(q, s, 0, -9); q.root.visible = s < 2.2 || s > 3.5; q.root.position.set(qx, 0.75, AT - 0.35 * back2); q.b.rotation.set(0, -0.75 * want * (1 - out) + out * (1 - back2) * 14 - 0.5 * back2, 0.22 * reach - 0.3 * Math.sin(shove * Math.PI)); eyes(q, back2 ? Math.sin(s * 8) * 0.034 : 0, back2 ? 0 : 0.02 * want, 1.1 + 0.25 * (shove > 0 ? 1 : 0)); q.mouth.scale.set(0.045, shove > 0 ? 0.045 : 0.02, 0.02); if (reach > 0) { gloves(q, 0.3, 0.9, 0.35); q.hands[0].position.set(-0.5 * reach, 0.9, 0.5 * reach); }
  W.gold.emissiveIntensity = 0.12 + 0.5 * lust * (1 - gone); W.fireL.color.set('#ff9a2a'); W.fireL.position.set(W.ring.position.x, W.ring.position.y - 0.1, AT + 0.95); W.fireL.intensity = 7 + 9 * lust * (1 - gone);
  if (rnd() < 0.5) puff(W.fire, W.ring.position.clone().add(V(rnd(-0.3, 0.3), rnd(-0.2, 0.2), rnd(-0.1, 0.2))), V(0, rnd(0.1, 0.6), 0), rnd(0.3, 0.7), 0.05, '#ffd95a');
  if (gone > 0 && gone < 1) for (let i = 0; i < 5; i++) puff(W.smoke, V(x + rnd(-0.3, 0.3), rnd(0.1, 1.5), AT + 0.1), V(rnd(-0.6, 0.6), rnd(0, 0.6), rnd(0, 0.5)), 0.5, 0.16, '#cfc6ff', { a: 0.4, grow: 2 }); tick(dt);
}
const shotRing = (s) => { const k = ease((s - 1.7) / 0.9), e = ease((s - 3.0) / 0.6); return { p: V(mix(0.25, 0, k), mix(1.25, 1.2, k) + e * 0.05, mix(3.5, 1.95, k) + e * 1.6), t: V(mix(0.2, 0, k), mix(1.0, 1.08, k) + e * 0.25, AT), f: 42, sh: 0.05 * Math.max(0, 1 - Math.abs(s - 1.54) / 0.1) }; };

// the city's blessing: a golden city, and a wave from the balcony
function setupCity() {
  dress(); const win = canvas(128, 256, (g, w, h) => { g.fillStyle = '#ffd35a'; g.fillRect(0, 0, w, h); g.fillStyle = '#7a3f12'; for (let y = 24; y < h - 20; y += 44) for (let x = 16; x < w - 20; x += 38) { g.beginPath(); g.arc(x + 9, y + 8, 9, Math.PI, 0); g.fill(); g.fillRect(x, y + 8, 18, 16); } }), wall = glossy('#ffffff', { map: win, metalness: 0.45, roughness: 0.35 }), gold = glossy('#ffc43a', { metalness: 0.8, roughness: 0.2 }), roof = glossy(W.cols[0]);
  W.towers = [[-1.55, -1.5, 0.42, 2.5], [1.55, -1.5, 0.42, 2.7], [-0.85, -1.9, 0.5, 3.1], [0.85, -1.9, 0.5, 2.9], [0, -2.3, 0.6, 3.7], [-1.95, -0.7, 0.32, 1.5], [1.95, -0.7, 0.32, 1.6], [-1.2, -0.85, 0.3, 1.2], [1.2, -0.85, 0.3, 1.1]].map(([x, z, r, h], i) => { const t = new THREE.Group(); t.position.set(x, -5, z); if (i % 3 === 1) { mesh(new THREE.BoxGeometry(r * 1.7, h, r * 1.7), wall, V(0, h / 2, 0), t); mesh(G.ball, gold, V(0, h, 0), t).scale.setScalar(r * 0.85); } else { mesh(new THREE.CylinderGeometry(r, r * 1.06, h, 24), wall, V(0, h / 2, 0), t); mesh(new THREE.ConeGeometry(r * 1.25, r * 2, 24), roof, V(0, h + r, 0), t); } mesh(G.small, gold, V(0, h + r * 2.05, 0), t).scale.setScalar(0.06); W.s.add(t); return { t, h: h + r * 2.4, at: 0.45 + (i * 5 % 9) * 0.085 }; });
  const b = W.balcony = new THREE.Group(); mesh(new THREE.CylinderGeometry(0.62, 0.5, 1.05, 32), wall, V(0, -0.53, 0), b); mesh(new THREE.CylinderGeometry(0.72, 0.68, 0.09, 36), gold, V(0, 0, 0), b); mesh(new THREE.TorusGeometry(0.68, 0.03, 10, 48), gold, V(0, 0.34, 0), b).rotation.x = Math.PI / 2; for (let i = 0; i < 18; i++) { const a = i / 18 * TAU; mesh(new THREE.CylinderGeometry(0.018, 0.026, 0.32, 8), gold, V(Math.cos(a) * 0.68, 0.18, Math.sin(a) * 0.68), b); } b.position.set(0, -0.6, AT); W.s.add(b);
}
function stepCity(s, dt) {
  const p = W.pins[0], up = ease((s - 0.95) / 0.55), rumble = s > 0.35 && s < 1.5 ? Math.sin(s * 90) * 0.012 : 0;
  for (const { t, h, at } of W.towers) { const k = back((s - at) / 0.45); t.position.y = s < at ? -h - 1 : -h * (1 - k); t.scale.set(1, 1, 1); if (s > at && !t.userData.puffed) { t.userData.puffed = true; for (let i = 0; i < 8; i++) puff(W.smoke, V(t.position.x + rnd(-0.4, 0.4), 0.1, t.position.z + 0.4), V(rnd(-1, 1), rnd(0.2, 1), rnd(0, 1)), rnd(0.4, 0.8), 0.4, '#ffe9b0', { a: 0.45, grow: 2 }); } }
  W.balcony.visible = s > 0.93; W.balcony.position.y = mix(-0.35, 1.05, up); const lift = s > 0.93 ? Math.max(0, W.balcony.position.y + 0.045) : 0, awe = ease((s - 0.5) / 0.15) * (1 - ease((s - 1.5) / 0.2)), wave = ease((s - 1.65) / 0.15); pose(p, s, 0, 0.5); p.root.position.y += lift; p.root.position.x += rumble; eyes(p, Math.sin(s * 5) * 0.03 * awe, 0.025 * awe, 1 + 0.25 * awe); if (awe > 0.5) p.mouth.scale.set(0.045, 0.045, 0.02);
  if (wave > 0) { p.hands[1].position.set(0.42 + 0.09 * Math.sin(s * 15), mix(0.62, 1.3, wave), 0.2); p.hands[0].position.set(-0.3, 0.55, 0.3); p.b.rotation.z = 0.05 * Math.sin(s * 7); p.mouth.scale.set(0.06, 0.03, 0.02); }
  if (s > 1.7 && s < 3.4) for (let i = 0; i < 3; i++) puff(W.smoke, V(rnd(-2.2, 2.2), 4.1, rnd(-1.6, 0.8)), V(rnd(-0.4, 0.4), rnd(-0.6, 0), 0), rnd(1, 1.8), rnd(0.07, 0.13), ['#ffd95a', '#ffffff', W.cols[0]][i], { g: 1.6 }); W.fireL.color.set('#ffdf8a'); W.fireL.position.set(0, 2.6, 1.4); W.fireL.intensity = 8 * up; tick(dt);
}
const shotCity = (s) => { const k = ease((s - 0.4) / 0.8), e = ease((s - 1.3) / 0.9); return { p: V(mix(-0.3, -0.9, k) + e * 0.9, mix(1.1, 1.0, k) + e * 0.75, mix(2.8, 4.9, k) - e * 0.1), t: V(0, mix(0.95, 1.4, k) + e * 0.55, AT - 0.3), f: mix(38, 44, k), sh: s > 0.4 && s < 1.5 ? 0.02 : 0 }; };

// a dungeon finished: treasure at last
function makeShoe(k) { const g = new THREE.Group(), red = glossy(['#d8402f', '#2f7fd0', '#3d9a55'][k % 3]), cream = glossy('#fff1d2'); mesh(G.ball, red, V(-0.05, 0.07, 0), g).scale.set(0.12, 0.085, 0.085); mesh(G.ball, cream, V(0.07, 0.05, 0), g).scale.set(0.13, 0.055, 0.08); mesh(G.ball, red, V(0.15, 0.045, 0), g).scale.set(0.07, 0.045, 0.072); mesh(new THREE.BoxGeometry(0.34, 0.022, 0.15), glossy('#4a2c1a'), V(0.03, 0.008, 0), g); return g; }
function setupChest() {
  const p = dress(); p.home.x = -0.85; const c = W.chest = new THREE.Group(), wood = glossy('#8a5226', { roughness: 0.6 }), gold = glossy('#ffc43a', { metalness: 0.8, roughness: 0.25 }); c.position.set(0.75, 0, AT - 0.1); c.rotation.y = -0.35; W.s.add(c);
  for (const [x, y, z, w, h, d] of [[0, 0.04, 0, 1.3, 0.08, 0.8], [0, 0.32, 0.38, 1.3, 0.6, 0.06], [0, 0.32, -0.38, 1.3, 0.6, 0.06], [0.63, 0.32, 0, 0.06, 0.6, 0.8], [-0.63, 0.32, 0, 0.06, 0.6, 0.8]]) mesh(new THREE.BoxGeometry(w, h, d), wood, V(x, y, z), c); for (const x of [-0.45, 0.45]) mesh(new THREE.BoxGeometry(0.1, 0.62, 0.84), gold, V(x, 0.31, 0), c);
  const lid = W.lid = new THREE.Group(), both = (m) => { const q = m.clone(); q.side = THREE.DoubleSide; return q; }; for (const x of [-0.62, 0.62]) { const e = mesh(new THREE.CircleGeometry(0.4, 28, 0, Math.PI), both(wood), V(x, 0, 0.41), lid); e.rotation.y = Math.PI / 2; } lid.position.set(0, 0.63, -0.41); const top = mesh(new THREE.CylinderGeometry(0.41, 0.41, 1.3, 32, 1, true, 0, Math.PI), both(wood), V(0, 0, 0.41), lid); top.rotation.set(0, 0, Math.PI / 2); for (const x of [-0.45, 0.45]) { const b = mesh(new THREE.CylinderGeometry(0.425, 0.425, 0.1, 32, 1, true, 0, Math.PI), both(gold), V(x, 0, 0.41), lid); b.rotation.z = Math.PI / 2; } mesh(new THREE.BoxGeometry(0.2, 0.24, 0.07), gold, V(0, 0.02, 0.83), lid); c.add(lid);
}
function stepChest(s, dt) {
  const p = W.pins[0], wind = ease((s - 0.6) / 0.2) * (1 - ease((s - 0.84) / 0.06)), hit = ease((s - 0.84) / 0.08) * (1 - ease((s - 1.0) / 0.2)), open = s > 0.92, t = Math.max(0, s - 0.92), eager = 1 - ease((s - 1.75) / 0.12);
  pose(p, s, 0, 0.35); p.b.rotation.y = 0.75; p.b.rotation.z = 0.28 * wind - 0.42 * hit; p.root.position.x += -0.12 * wind + 0.42 * hit; eyes(p, 0.01, -0.012, 1.15); p.mouth.scale.set(0.06, 0.03 * eager + 0.01, 0.02); gloves(p, 0.36, 0.7, 0.25);
  W.lid.rotation.x = open ? -1.95 * (1 - Math.exp(-t * 9) * Math.cos(t * 17)) : Math.sin(s * 50) * 0.01 * wind; W.fireL.color.set('#ffd25a'); W.fireL.position.set(0.75, 1, AT); W.fireL.intensity = open ? 9 + 26 * Math.exp(-t * 5) : 0;
  if (open && t < 0.7) for (let i = 0; i < 5; i++) puff(W.fire, V(0.75 + rnd(-0.5, 0.5), 0.6, AT - 0.1 + rnd(-0.3, 0.3)), V(rnd(-0.5, 0.5), rnd(1, 4), rnd(-0.3, 0.5)), rnd(0.4, 0.9), rnd(0.06, 0.2), '#ffe28a');
  const n = open ? Math.min(14, Math.floor(t / 0.055)) : 0; W.shoes = W.shoes || 0; while (W.shoes < n) { const r = makeShoe(W.shoes); r.scale.setScalar(1.35); r.position.set(0.75 + rnd(-0.3, 0.3), 0.8, AT - 0.1); W.s.add(r); W.hats.push({ root: r, v: V(rnd(-2.6, 1.5), rnd(3.2, 5.2), rnd(0.2, 2.6)), w: V(rnd(-8, 8), rnd(-8, 8), rnd(-8, 8)), r: 0.12, h: 0.03, hat2: true }); W.shoes++; }
  if (s > 1.78) { const f = ease((s - 1.78) / 0.15), tw = ease((s - 2.15) / 0.15); eyes(p, 0.02 * (1 - tw), -0.034 * f * (1 - tw), 1.05); p.eyes.forEach((e) => { e.scale.y = 1.05 - 0.45 * f; }); p.b.rotation.y = 0.75 * (1 - tw); gloves(p, 0.44, 0.5, 0.1); blink(p, s, [2.5]); } tick(dt);
}
const shotChest = (s) => { const k = ease((s - 0.7) / 0.5), e = ease((s - 1.8) / 0.6); return { p: V(mix(-0.4, 0.05, k), mix(1.2, 1.45, k), mix(3.3, 3.9, k) + e * 0.3), t: V(mix(-0.2, 0, k), mix(0.85, 0.95, k) + e * 0.25, AT), f: 42, sh: 0.06 * Math.max(0, 1 - Math.abs(s - 0.94) / 0.12) }; };

// the monarch: enjoy it while it lasts
function setupMonarch() { only(2); const [p, q] = W.pins; dressPin(p, W.pictures[0] || W.picture, W.info.colors); dressPin(q, W.pictures[1], (W.info.pair || [])[1]); p.home.set(0, 0.75, AT); W.crown = makeCrown(); W.crown.scale.setScalar(0.66); W.s.add(W.crown); }
function stepMonarch(s, dt) {
  const [p, q] = W.pins, fall = clamp((s - 0.25) / 0.35), landed = s > 0.6, grab = s > 1.95, run = (s - 1.42) / 0.53; pose(p, s, 0, -9); const squash = Math.max(0, 1 - Math.abs(s - 0.64) / 0.07) * 0.14; p.b.scale.set(1 + squash, 1 - squash, 1 + squash); const proud = ease((s - 0.75) / 0.15) * (1 - ease((s - 1.98) / 0.05)), feel = ease((s - 2.15) / 0.12), oh = ease((s - 2.5) / 0.1);
  eyes(p, 0, 0.03 * (landed ? 0 : 1), 1 + 0.25 * oh + 0.1 * (1 - fall), mix(0.044, 0.026, oh)); if (proud > 0) { p.eyes.forEach((e) => { e.scale.y = 1 - 0.75 * proud; }); p.mouth.scale.set(0.06, 0.018, 0.02); p.b.rotation.x = -0.12 * proud; gloves(p, 0.34, 0.5, 0.18); } if (feel > 0) { p.hands.forEach((h, i) => h.position.set((i ? 1 : -1) * mix(0.4, 0.17, feel), mix(0.6, 1.5 + 0.05 * Math.abs(Math.sin(s * 16)), feel), 0.1)); p.mouth.scale.set(0.045, 0.012 + 0.05 * oh, 0.02); eyes(p, -0.03 * oh * (s < 3 ? 1 : 0), 0.034 * (1 - oh), 1 + 0.25 * oh, mix(0.044, 0.026, oh)); }
  // the thief hops in from the right and out to the left
  const x = run < 0 ? 4 : run < 1 ? mix(3.4, 0.45, run) : 0.45 - (s - 1.95) * 5.4, hop = Math.abs(Math.sin(s * 15)) * 0.16, jump = Math.max(0, 1 - Math.abs(s - 1.97) / 0.2) * 0.75; q.root.visible = run > 0 && x > -4.4; q.home.set(x, 0.75, AT + 0.42); pose(q, s, 0, -9); q.root.position.set(x, 0.75 + hop + jump, AT + 0.42); q.b.rotation.set(0, -1.0, 0.2); eyes(q, grab ? 0 : -0.02, grab ? 0 : 0.02, 1.15); q.mouth.scale.set(0.06, 0.03, 0.02); gloves(q, 0.3, grab ? 1.45 : 0.95 + 0.4 * clamp(jump * 2), 0.12);
  const own = p.b.localToWorld(V(0, 1.45, 0)), his = q.b.localToWorld(V(0, 1.46, 0)); if (!grab) W.crown.position.set(own.x, landed ? own.y : mix(5, own.y, fall * fall), own.z); else W.crown.position.lerpVectors(own, his, ease((s - 1.95) / 0.08)); W.crown.rotation.set(0, landed ? 0 : s * 6, grab ? 0.25 : 0); W.crown.visible = x > -4.4 || !grab;
  if (landed && !W.shine) { W.shine = true; for (let i = 0; i < 30; i++) { const a = rnd(0, TAU); puff(W.fire, V(0, 1.6, AT), V(Math.cos(a) * rnd(0.5, 3), rnd(-0.4, 2.4), Math.sin(a) * rnd(0.5, 3)), rnd(0.3, 0.8), rnd(0.06, 0.18), '#ffe28a', { g: 2 }); } } W.fireL.color.set('#ffdf8a'); W.fireL.position.set(0, 2.3, AT + 1); W.fireL.intensity = 9 * proud; tick(dt);
}
const shotMonarch = (s) => { const k = ease((s - 0.3) / 0.8), e = ease((s - 1.35) / 0.3), z = ease((s - 2.35) / 0.4); return { p: V(0, mix(1.35, 1.2, k) + z * 0.1, mix(3.1, 2.7, k) + e * 1.1 - z * 0.3), t: V(0, mix(1.3, 1.1, k) + z * 0.25, AT), f: 40 }; };

// a mass exile: a black hole at the end of the lane, and one who won't let go
function setupHole() {
  only(10); const cols = ['W', 'U', 'B', 'R', 'G']; W.pins.forEach((p, i) => dressPin(p, W.pictures.length ? W.pictures[i % W.pictures.length] : null, cols[i % 5]));
  const g = W.hole = new THREE.Group(), tex = canvas(512, 512, (c) => { c.translate(256, 256); const q = c.createRadialGradient(0, 0, 60, 0, 0, 256); q.addColorStop(0, '#000'); q.addColorStop(0.3, '#12041f'); q.addColorStop(0.42, '#ffb14a'); q.addColorStop(0.6, 'rgba(200,60,255,.75)'); q.addColorStop(1, 'rgba(30,10,90,0)'); c.fillStyle = q; c.fillRect(-256, -256, 512, 512); c.lineCap = 'round'; for (let a = 0; a < 16; a++) { c.strokeStyle = a % 3 ? 'rgba(255,225,170,.5)' : 'rgba(120,200,255,.6)'; c.lineWidth = 3 + a % 4 * 2; c.beginPath(); for (let i = 0; i < 26; i++) { const t = a / 16 * TAU + i * 0.09, d = 105 + i * 5.4; c.lineTo(Math.cos(t) * d, Math.sin(t) * d); } c.stroke(); } });
  W.swirls = [1, 1.35].map((k, i) => { const m = new THREE.Mesh(new THREE.CircleGeometry(2.1 * k, 64), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: i ? 0.45 : 1 })); m.position.z = -i * 0.05; g.add(m); return m; }); const core = new THREE.Mesh(new THREE.CircleGeometry(0.72, 48), new THREE.MeshBasicMaterial({ color: '#000' })); core.position.z = 0.03; g.add(core); g.position.set(0, 1.5, -4.3); W.s.add(g); W.pins[0].home.set(0, 0.75, -0.2);
  const f = W.pins[0], turn = W.face = new THREE.Group(), inner = new THREE.Group(); turn.position.y = 1.25; inner.position.y = -1.25; turn.add(inner); f.b.add(turn); inner.add(...f.eyes, ...f.brows, f.mouth);
}
function stepHole(s, dt) {
  const open = back((s - 0.35) / 0.5), shut = ease((s - 2.75) / 0.18), pull = ease((s - 0.7) / 0.6); W.hole.visible = s > 0.35; W.hole.scale.setScalar(Math.max(0.001, open * (1 - shut))); W.swirls.forEach((m, i) => { m.rotation.z = -s * (i ? 3 : 7); });
  if (s > 0.6 && s < 2.75) for (let i = 0; i < 5; i++) { const a = rnd(0, TAU), r = rnd(1.5, 3.4), q = V(Math.cos(a) * r, 1.5 + Math.sin(a) * r * 0.6, rnd(-1, 2.6)); if (q.y > 0.05) puff(W.fire, q, V(-q.x, 1.5 - q.y, -4.3 - q.z).multiplyScalar(1.7), 0.55, rnd(0.04, 0.1), i % 2 ? '#ffd9a0' : '#b98aff', { a: 0.8 }); }
  W.fireL.color.set('#c070ff'); W.fireL.position.set(0, 1.6, -3.4); W.fireL.intensity = 26 * clamp(open) * (1 - shut);
  for (const p of W.pins) {
    const h = p.home, last = p.n === 0, at = last ? 2.45 : 1.75 - 0.24 * Math.round(-h.z / 1.04) + p.ph * 0.03, u = clamp((s - at) / (last ? 0.28 : 0.42)); if (u >= 1) { p.root.visible = false; continue; }
    if (!u && !last) { pose(p, s, ease((s - 0.45) / 0.15), 0.52); p.b.rotation.x = -0.34 * pull; p.root.position.z -= 0.25 * pull; p.root.position.x += Math.sin(s * 60 + p.ph) * 0.02 * pull; continue; }
    if (last && !u) { // holds on to the lane with both gloves
      const fly = ease((s - 1.35) / 0.22), flap2 = Math.sin(s * 24) * 0.1 * fly; pose(p, s, ease((s - 0.45) / 0.15) * (1 - fly), 0.52); p.b.scale.set(1, 1, 1); p.b.rotation.set(-0.34 * pull * (1 - fly), 0, 0); W.face.rotation.x = -1.05 * fly; p.root.rotation.set(1.2 * fly + flap2, 0, flap2); p.root.position.set(Math.sin(s * 40) * 0.015, mix(0.75, 0.86, fly) + flap2 * 0.4, h.z - 0.25 * pull - 0.35 * fly); eyes(p, 0, 0, 1.35, 0.027); p.mouth.scale.set(0.05, 0.065, 0.02);
      if (fly > 0) { const slip = clamp((s - 2.0) / 0.45); p.hands.forEach((q, i) => { p.b.updateWorldMatrix(true, false); q.position.copy(p.b.worldToLocal(V((i ? 1 : -1) * 0.2, 0.09, 0.5 - 0.3 * slip + (i ? 0.03 : -0.03) * Math.sin(s * 30)))); }); } p.from = p.root.position.clone(); continue;
    }
    const e = u * u, a = u * 5 + p.ph; p.from = p.from || p.root.position.clone(); p.root.position.set(mix(p.from.x, 0, e) + Math.sin(a) * 0.5 * Math.sin(u * Math.PI), mix(p.from.y, 1.5, e) + Math.cos(a) * 0.4 * Math.sin(u * Math.PI), mix(p.from.z, -4.2, e)); p.root.rotation.set(-a * 1.5, a, a); p.root.scale.set(mix(1, 0.12, e), mix(1, 0.5, e), mix(1, 0.12, e)); gloves(p, 0.5, 1, 0.1); eyes(p, 0, 0, 1.4, 0.026);
  }
  if (shut >= 1 && !W.closed) { W.closed = true; for (let i = 0; i < 40; i++) { const a = rnd(0, TAU); puff(W.fire, V(0, 1.5, -4.2), V(Math.cos(a) * rnd(1, 4), Math.sin(a) * rnd(1, 4), rnd(0, 3)), rnd(0.3, 0.6), rnd(0.08, 0.2), i % 2 ? '#ffffff' : '#c070ff'); } } tick(dt);
}
const shotHole = (s) => { const k = ease((s - 0.4) / 0.6), e = ease((s - 1.3) / 0.4), z = ease((s - 2.55) / 0.4); return { p: V(mix(-0.8, -1.5, k) + e * 0.35 + z * 1.15, mix(1.2, 1.55, k) - e * 0.3 + z * 0.5, mix(3.6, 4.3, k) - e * 1.3 + z * 1.2), t: V(0, mix(1, 1.15, k) - e * 0.2 + z * 0.65, -1.4 + e * 0.7 - z), f: 44, sh: 0.02 * (s > 0.7 && s < 2.75 ? 1 : 0) }; };

Object.assign(SCENES, {
  speed: { small: true, rack: true, word: 'MAX SPEED!', text: 2.55, end: 4.1, step: stepSpeed, shot: shotSpeed, setup: setupSpeed, label: 'speed', tally: (s) => (s < 2 ? [gear(s), gear(s) ? Math.max(0, 1 - (s - GEAR[gear(s) - 1]) / 0.18) : 0] : null),
    cues: [...GEAR.map((g, i) => [g, (t) => { noise(t, 0.4, 200 + i * 130, 1, 0.5 + i * 0.12, 'lowpass', 500 + i * 350); tone(t, 120 + i * 70, 0.38, 0.14, 'sawtooth', 200 + i * 120); }]), [1.98, (t) => { noise(t, 0.9, 900, 0.8, 1, 'bandpass', 200); tone(t, 900, 0.7, 0.2, 'sawtooth', 90); }]] },
  meld: { small: true, rack: true, word: 'MELDED!', text: 2.5, end: 4, step: stepMeld, shot: shotMeld, setup: setupMeld,
    cues: [[0.45, (t) => { boing(t, 420); boing(t + 0.14, 520); }], [1.05, (t) => tone(t, 200, 0.26, 0.2, 'sawtooth', 900)], [1.31, (t) => { noise(t, 0.5, 400, 0.7, 1); tone(t, 90, 0.5, 0.5, 'sine', 45); [523, 659, 784].forEach((f) => tone(t + 0.05, f, 0.8, 0.1, 'triangle')); }], [2.36, (t) => { plop(t, 500); plop(t + 0.05, 560); }]] },
  ring: { small: true, rack: true, word: 'MINE!', text: 3.4, end: 5, step: stepRing, shot: shotRing, setup: setupRing,
    cues: [[0.1, (t) => [880, 1109, 1319].forEach((f, i) => tone(t + i * 0.12, f, 0.9, 0.07, 'sine'))], [0.8, (t) => plop(t, 700)], [1.5, (t) => { noise(t, 0.12, 400, 2, 1); boing(t, 300); }], [1.75, (t) => { tone(t, 110, 1.2, 0.2, 'sawtooth', 116); for (let i = 0; i < 6; i++) tone(t + i * 0.2, 1480 + (i % 2) * 90, 0.3, 0.05, 'sine'); }], [3.1, (t) => tone(t, 1500, 0.8, 0.12, 'sine', 300)], [4, (t) => { for (let i = 0; i < 4; i++) plop(t + i * 0.26, 260); }]] },
  city: { small: true, word: 'BLESSED!', text: 2.35, end: 3.95, step: stepCity, shot: shotCity, setup: setupCity,
    cues: [[0.4, (t) => { noise(t, 1.1, 110, 1, 0.9, 'lowpass'); for (let i = 0; i < 9; i++) tone(t + 0.05 + i * 0.085, 330 + i * 60, 0.2, 0.08, 'triangle'); }], [1.65, (t) => [523, 659, 784, 1047].forEach((f, i) => tone(t + i * 0.1, f, 0.7, 0.1, 'square'))]] },
  dungeon: { small: true, word: 'TREASURE?', text: 2.4, end: 3.95, step: stepChest, shot: shotChest, setup: setupChest,
    cues: [[0.88, (t) => { noise(t, 0.12, 500, 2, 1); [523, 659, 784, 1047].forEach((f, i) => tone(t + 0.08 + i * 0.08, f, 0.5, 0.1, 'square')); }], [1.3, (t) => { for (let i = 0; i < 12; i++) noise(t + Math.random() * 0.8, 0.05, 700 + Math.random() * 500, 4, 0.5); }], [2.15, (t) => { tone(t, 330, 0.25, 0.12, 'square', 311); tone(t + 0.25, 262, 0.5, 0.12, 'square', 240); }]] },
  monarch: { small: true, rack: true, word: 'CROWNED!', text: 2.6, end: 4.05, step: stepMonarch, shot: shotMonarch, setup: setupMonarch,
    cues: [[0.6, (t) => { tone(t, 1300, 0.5, 0.15, 'triangle'); [392, 523, 659].forEach((f, i) => tone(t + 0.1 + i * 0.1, f, 0.5, 0.1, 'square')); }], [1.45, (t) => { for (let i = 0; i < 5; i++) plop(t + i * 0.2, 420); }], [1.95, (t) => boing(t, 700, 0.2)], [2.5, (t) => tone(t, 500, 0.5, 0.14, 'triangle', 200)]] },
  hole: { small: true, rack: true, word: 'EVICTED!', text: 2.95, end: 4.4, step: stepHole, shot: shotHole, setup: setupHole,
    cues: [[0.35, (t) => { noise(t, 2.4, 160, 1, 0.8, 'lowpass', 700); tone(t, 60, 2.4, 0.3, 'sawtooth', 130); }], [1.2, (t) => { for (let i = 0; i < 9; i++) tone(t + i * 0.09, 700 + Math.random() * 300, 0.3, 0.06, 'sine', 200); }], [2.45, (t) => tone(t, 900, 0.32, 0.16, 'sine', 150)], [2.92, (t) => plop(t, 200)]] },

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
  if (gone.length >= RARE.wipe) { const ex = gone.filter((x) => x.how === 'exile').length > gone.length / 2; return { kind: ex ? 'hole' : 'wipe', items: gone, sub: `${gone.length} creatures ${ex ? 'were exiled' : 'died'}` }; }
  const big = real.filter((x) => x.commander || x.walker || x.power >= RARE.power);
  if (!big.length) return null;
  const x = big[Math.floor(roll() * big.length)], kind = x.how === 'exile' && roll() < RARE.saucer ? 'saucer' : x.how;
  return SCENES[kind] ? { kind, items: [x], sub: `${x.name} ${SAY[kind]}` } : null;
}
// Milestones: once a game for each player, and the harder it is to get there, the better the odds
export const MILESTONES = {
  meld: { chance: 1, done: (s, p) => s.players[p].zones.battlefield.some((i) => (s.cards[i] || {}).meldParts), say: (you, n) => `${n} melded two cards into one` }, // two exact cards together, in one of 21 cards' decks
  speed: { chance: 0.5, done: (s, p) => (s.players[p].speed || 0) >= 4, say: (you, n) => `${n} reached max speed` }, // at least three more of your turns, with an opponent losing life in each
  ring: { chance: 0.35, done: (s, p) => (s.players[p].ringTimes || 0) >= 4, say: (you, n) => `The Ring has tempted ${you ? 'you' : n} 4 times` },
  dungeon: { chance: 0.3, done: (s, p) => (s.players[p].dungeonsCompleted || 0) > 0, say: (you, n) => `${n} completed a dungeon` },
  city: { chance: 0.15, done: (s, p) => !!s.players[p].cityBlessing, say: (you, n) => `${n} ${you ? 'have' : 'has'} the city's blessing` },
  monarch: { chance: 0.1, done: (s, p) => s.monarch === p, say: (you, n) => `${n} ${you ? 'are' : 'is'} the monarch, for now` },
};
// the milestones reached since the last look: [{ kind, pid }]
export function newMilestones(state, pids) {
  const had = state.milestones || (state.milestones = {}), out = [];
  for (const pid of pids) for (const [kind, m] of Object.entries(MILESTONES)) if (!had[kind + pid] && m.done(state, pid)) { had[kind + pid] = true; out.push({ kind, pid }); }
  return out;
}
function playMilestone(state, { kind, pid }) {
  const you = pid === 'p', cmd = (p) => Object.values(state.cards).find((c) => c.isCommander && c.owner === p), pic = (c) => (c ? img({ def: c.def, face: 0 }) : ''), ci = (c) => ((c && (DB[c.def] || {}).ci) || []).join(''), me = cmd(pid);
  let out = [pid], arts = [pic(me)], pair = [], colors = ci(me);
  if (kind === 'monarch' || kind === 'ring') { const foe = seats().filter((p) => p !== pid && !state.players[p].lost); out = [pid, foe[Math.floor(Math.random() * foe.length)] || pid]; arts.push(pic(cmd(out[1]))); pair = ['', ci(cmd(out[1]))]; }
  if (kind === 'meld') { const c = state.players[pid].zones.battlefield.map((i) => state.cards[i]).find((x) => x && x.meldParts), half = c.meldParts.map((i) => state.cards[i]); arts = [...half.map(pic), pic(c)]; pair = half.map(ci); colors = ci(c); }
  playKnockout({ out, by: state.active, kind, sub: MILESTONES[kind].say(you, seatNameCap(pid)), art: arts[0], info: { colors, commander: !['meld', 'monarch', 'ring'].includes(kind), arts, pair } });
}
const SEEN = 'edhpt:moments', img = (x) => { const d = DB[x.def], f = d && (d.faces[x.face] || d.faces[0]); return (f && f.img) || (d && d.faces[0].img) || ''; };
let lastState = null;
export function watchMoments(state) {
  farewell.on = true;
  // a game that was just loaded or undone: what's already there isn't news
  const fresh = newMilestones(state, seats()), known = lastState === state; lastState = state;
  if (known && fresh.length && knockoutSettings().creatures && canPlay() && !state.winner && state.phase === 'play') {
    const hit = fresh.find((m) => Math.random() < MILESTONES[m.kind].chance);
    if (hit) { farewell.list.length = 0; return playMilestone(state, hit); }
  }
  if (!farewell.list.length) return;
  const batch = farewell.list.splice(0);
  if (state.hadMoment || !knockoutSettings().creatures || !canPlay() || state.winner || state.phase !== 'play') return;
  const m = pickMoment(batch, (x) => (state.cards[x.iid] || {}).zone === 'battlefield');
  if (!m || Math.random() >= (m.items.length > 1 ? RARE.wipeChance : RARE.chance)) return;
  let seen = []; try { seen = JSON.parse(localStorage.getItem(SEEN) || '[]'); } catch (e) { /* private mode */ }
  if (seen.includes(m.kind)) return;
  try { localStorage.setItem(SEEN, JSON.stringify([m.kind, ...seen].slice(0, 2))); } catch (e) { /* private mode */ }
  state.hadMoment = true;
  const x = m.items[0], arts = m.items.length > 1 ? [...new Set(m.items.map(img))].slice(0, 10) : null;
  playKnockout({ out: [x.ctl], by: state.active, sub: m.sub, kind: m.kind, art: arts ? '' : img(x), info: { colors: x.colors, commander: x.commander, arts } });
}
