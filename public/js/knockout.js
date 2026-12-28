// When a player is knocked out: a short 3D bowling scene over the table, with ten wizard pins in the loser's color. A flaming
// ball for damage, a ball with the commander's art for commander damage, a queasy last pin for poison, and dominoes for an
// empty library (SCENES). It follows the chosen look, a click or key skips it, and the AI waits for it.
// Nothing here changes the game: it only watches who has lost. three.js (js/vendor) is loaded the first time it plays.
import { DB } from './data.js';
import { seats, seatName, seatNameCap } from './state.js';
import { currentTheme } from './theme.js';

let THREE, V, G; // set by load()
const KEY = 'edhpt:knockout';
export function knockoutSettings() {
  try { return { on: true, creatures: true, sound: false, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch (e) { return { on: true, creatures: true, sound: false }; }
}
export function setKnockout(change) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...knockoutSettings(), ...change })); } catch (e) { /* private mode: just don't remember it */ }
}

// ---------- how the alley looks in each look (settings). Hats, ball and lettering use the look's own player colors and font.
const DAY = { gutter: '#3a322e', pit: '#0c1010', env: 0.75, key: 2.6, rimA: '#ffd9a0', rimB: '#7fe0d8', rim: 14, band: '#d8321f', rough: 0.22 };
const NIGHT = { night: true, gutter: '#14101f', pit: '#06050c', env: 0.42, key: 1.5, rim: 42, rough: 0.16 };
const LOOKS = {
  broadcast: { ...DAY, sky: '#0b1020', air: '#5c6886', wood: ['#a9b3c9', '#9ca7c0', '#b4bdd1', '#929eb9'], seam: '#27345a', arrow: '#e0761a', wall: '#1a2545', gutter: '#1a2138', cap: '#ff9f43', rimA: '#ff9f43', rimB: '#57b8ff', rim: 26, band: '#ff6b2b', stars: ['#ff9f43', '#57b8ff', '#e4e7ef', '#34457a'], points: 5, pop: '#ff7a1f', pop2: '#5a2400' },
  spellbook: { ...DAY, sky: '#1d110d', air: '#7a6648', wood: ['#cfae7a', '#c4a26d', '#d8ba89', '#b99761'], seam: '#4a2c14', arrow: '#7a1f18', wall: '#4a2018', gutter: '#24140f', cap: '#d4ab55', rimA: '#ffcf80', rimB: '#ff9c5a', band: '#9c2a1e', stars: ['#d4ab55', '#f1e6cc', '#b2442f', '#8a6a34'], pop: '#b2442f', pop2: '#3a120a' },
  arcade: { ...NIGHT, sky: '#07040f', wood: ['#2a1a55', '#23154a', '#321f63', '#1f1242'], seam: '#07040f', arrow: '#ffe14d', wall: '#170e2e', cap: '#22e4ff', rimA: '#ff3d8b', rimB: '#22e4ff', band: '#ff3d8b', stars: ['#ff3d8b', '#22e4ff', '#ffe14d', '#6dff6a'], pop: '#ff3d8b', pop2: '#3a0c6a' },
  desk: { ...DAY, sky: '#1c120c', air: '#7c6a50', wood: ['#a26c40', '#935f36', '#ae774a', '#87552e'], seam: '#3a2212', arrow: '#f2e0b8', wall: '#274536', gutter: '#23170f', cap: '#d8b25c', rimA: '#ffd28a', rimB: '#ffb066', band: '#c0452f', stars: ['#d8b25c', '#f2e8d8', '#c0452f', '#4c7a60'], pop: '#c0452f', pop2: '#40130a' },
  pizza: { ...DAY, sky: '#2a120c', wood: ['#e4bd82', '#d9ae70', '#ecc994', '#dfb67a'], seam: '#8a5a2a', arrow: '#b5301f', wall: '#b5301f', gutter: '#45211a', cap: '#3f8f4a', rimB: '#ffb27a', stars: ['#fff4e0', '#f2b33d', '#5aa862', '#fff4e0'], points: 6, pop: '#d23a28', pop2: '#571208' },
  meadow: { ...DAY, sky: '#2a8be0', air: '#a9cbe0', pit: '#123a1c', wood: ['#c98d4e', '#bd8143', '#d49a5b', '#b1763a'], seam: '#5a3414', arrow: '#ffffff', wall: '#3f9ff0', gutter: '#2f7a35', cap: '#4cc24a', rimA: '#fff0b0', rimB: '#bfe6ff', stars: ['#ffffff', '#ffcf33', '#ffffff', '#8fe08a'], points: 5, pop: '#ff5a3d', pop2: '#5a1430' },
  refinery: { ...NIGHT, sky: '#140d30', wood: ['#3a3f6e', '#333862', '#434978', '#2d3158'], seam: '#120b2e', arrow: '#ffcc28', wall: '#231a52', cap: '#ffcc28', rimA: '#ff8a3c', rimB: '#3cb4ff', band: '#ff5a3d', stars: ['#ffcc28', '#3cb4ff', '#ff5a3d', '#8a7bd8'], pop: '#ff7a2a', pop2: '#4a1470' },
  glass: { ...NIGHT, sky: '#0b1020', wood: ['#4a5c94', '#42538a', '#5367a2', '#3b4a7c'], seam: '#1a2344', arrow: '#ffffff', wall: '#1c2a55', cap: '#8fd3ff', rimA: '#b38cff', rimB: '#5ac8fa', band: '#5ac8fa', rough: 0.07, stars: ['#8fd3ff', '#b38cff', '#ffffff', '#5be0a6'], pop: '#5ac8fa', pop2: '#1a2f7a' },
  classic: { ...DAY, sky: '#0d1714', air: '#6f7a66', wood: ['#cda066', '#c1945a', '#d8ae76', '#b6894f'], seam: '#5a3c18', arrow: '#1f4a38', wall: '#1f3f34', gutter: '#13211d', cap: '#d3aa52', stars: ['#d3aa52', '#ece6d4', '#dc7660', '#3f7a64'], pop: '#dc7660', pop2: '#4a1a10' },
  bowling: { ...DAY, sky: '#0b2f33', pit: '#0c1c1d', wood: ['#e0b070', '#d29d58', '#e8bd82', '#d8a662'], seam: '#7a4a1c', arrow: '#6b2f12', wall: '#14555a', cap: '#e4573d', stars: ['#f0b13a', '#e4573d', '#fff1cf', '#7fc4b8'], pop: '#e4573d', pop2: '#5c1a10' },
  cosmic: { ...NIGHT, sky: '#0a0620', wood: ['#33297a', '#2a2166', '#3b3088', '#2f256f'], seam: '#0b0722', arrow: '#b6ff3c', wall: '#1b1348', cap: '#2fe6ff', rimA: '#ff3ea5', rimB: '#2fe6ff', band: '#ff3ea5', stars: ['#ff3ea5', '#2fe6ff', '#b6ff3c', '#ffd23c'], pop: '#ff3ea5', pop2: '#4a0c8a' },
};
const CSS=`#knockout{position:fixed;inset:0;z-index:400;cursor:pointer;background:#000;overflow:hidden;container-type:size}
#knockout canvas{width:100%!important;height:100%!important;display:block}
#knockout .ko-title{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;padding-top:5cqh;pointer-events:none;opacity:0}
#knockout .ko-word{display:flex;font:var(--ko-w) min(calc(15cqw*var(--ko-n,1)),24cqh)/1.05 var(--f-display);color:#fff8e6;transform:rotate(-5deg)}
#knockout .ko-word span{display:block;text-shadow:0 .012em 0 var(--pop),0 .024em 0 var(--pop),0 .036em 0 var(--pop),0 .048em 0 var(--pop),0 .06em 0 var(--pop2),0 .075em 0 var(--pop2),0 .1em .12em rgb(0 0 0/.6)}
#knockout.small{inset:auto;left:50%;top:46%;width:min(760px,86vw,120vh);aspect-ratio:16/10;border:10px solid #17131c;border-radius:18px;box-shadow:0 0 0 3px var(--brass),0 24px 60px rgb(0 0 0/.6);transform:translate(-50%,-50%) scale(0)}
#knockout.small .ko-skip{font-size:13px;right:12px;bottom:9px}
#knockout.night .ko-word span{text-shadow:0 0 .05em #fff,0 0 .14em var(--pop),0 0 .3em var(--pop),0 .05em 0 var(--pop2)}
#knockout .ko-sub{margin-top:1.4cqh;padding:.5em 1.1em;max-width:92cqw;text-align:center;background:var(--brass);color:var(--brass-ink,#1a1208);font:800 min(2.6cqw,4.2cqh)/1.2 var(--f-body);border-radius:.25em}
#knockout .ko-tally{position:absolute;left:3cqw;top:4cqh;color:#fff;text-align:center;opacity:0;text-shadow:0 .03em .15em rgb(0 0 0/.8)}
#knockout .ko-tally b{display:block;font:800 min(11cqw,18cqh)/1 var(--f-body)}
#knockout .ko-tally span{font:700 min(2cqw,3.4cqh)/1.2 var(--f-body)}
#knockout .ko-skip{position:absolute;right:18px;bottom:14px;font:600 15px var(--f-body);color:#fff;text-shadow:0 1px 4px #000}`;

const clamp=(x,a=0,b=1)=>Math.min(b,Math.max(a,x)),ease=x=>{x=clamp(x);return x*x*(3-2*x)},mix=(a,b,t)=>a+(b-a)*t;
const back=x=>{x=clamp(x)-1;return 1+2.7*x*x*x+1.7*x*x};
let seed=7;const rnd=(a=0,b=1)=>{seed=(seed*16807)%2147483647;return a+(b-a)*seed/2147483647};
// ---------- small helpers
const canvas=(w,h,draw)=>{const c=document.createElement('canvas');c.width=w;c.height=h;draw(c.getContext('2d'),w,h);const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=8;return t};
const star=(g,x,y,r,n=5,k=.45)=>{g.beginPath();for(let i=0;i<n*2;i++){const a=i*Math.PI/n-Math.PI/2,q=i%2?r*k:r;g.lineTo(x+q*Math.cos(a),y+q*Math.sin(a))}g.closePath();g.fill()};
const mat=(color,o={})=>new THREE.MeshPhysicalMaterial({color,roughness:.3,clearcoat:.8,clearcoatRoughness:.15,...o});
const mesh=(g,m,p,parent)=>{const x=new THREE.Mesh(g,m);x.position.copy(p||V(0,0,0));x.castShadow=x.receiveShadow=true;parent&&parent.add(x);return x};
const makeG=()=>({pin:new THREE.LatheGeometry([[0,0],[.13,0],[.19,.04],[.27,.22],[.32,.45],[.31,.6],[.25,.78],[.175,.93],[.16,1],[.185,1.1],[.225,1.2],[.225,1.31],[.17,1.42],[.08,1.48],[0,1.5]].map(p=>new THREE.Vector2(...p)),40),
 ball:new THREE.SphereGeometry(1,40,28),small:new THREE.SphereGeometry(1,20,14),band:new THREE.TorusGeometry(.172,.018,8,32),brim:new THREE.CylinderGeometry(.36,.38,.035,32),cone:new THREE.CylinderGeometry(.1,.225,.3,28),tip:new THREE.ConeGeometry(.1,.3,24),beard:new THREE.LatheGeometry([[0,-.36],[.03,-.3],[.075,-.17],[.125,-.04],[.15,.05],[.14,.11],[.09,.15],[0,.165]].map(p=>new THREE.Vector2(...p)),24),mouth:new THREE.TorusGeometry(.05,.014,8,20,Math.PI)});
// ---------- the alley
const HOLE=.56,HOLE_AT=9.4; // half its width, and where it is on the lane (world z = 8.8 - this)
function world(L,cols,solo=false){
 const day=!L.night,s=new THREE.Scene();s.background=new THREE.Color(L.sky);s.fog=new THREE.Fog(L.sky,14,34);
 const envS=new THREE.Scene();envS.background=new THREE.Color(L.air||(day?'#8f8674':'#1c1440'));
 for(const [c,x,y,z,w,h] of [['#ffffff',0,6,2,7,3],[L.rimA,-7,2,0,2,5],[L.rimB,7,2,0,2,5]]){const q=new THREE.Mesh(new THREE.BoxGeometry(w,.2+(x?h:0),x?4:h),new THREE.MeshBasicMaterial({color:new THREE.Color(c).multiplyScalar(5)}));q.position.set(x,y,z);envS.add(q)}
 const pm=new THREE.PMREMGenerator(renderer);s.environment=pm.fromScene(envS,.03).texture;
 const white=mat('#fff9ee',{envMapIntensity:L.env}),M=(c,o)=>mat(c,{envMapIntensity:L.env,...o});
 // lane
 const lane=canvas(512,2048,(g,w,h)=>{const n=20;for(let i=0;i<n;i++){let y=-rnd(0,500);while(y<h){const l=rnd(500,1000);g.fillStyle=L.wood[Math.floor(rnd(0,3.99))];g.fillRect(i*w/n,y,w/n,l);g.fillStyle=L.seam;g.globalAlpha=.5;g.fillRect(i*w/n,y,w/n,2);g.globalAlpha=1;y+=l}g.fillStyle=L.seam;g.globalAlpha=.45;g.fillRect(i*w/n,0,1.5,h);g.globalAlpha=1}});
 const arrows=canvas(512,512,(g)=>{g.fillStyle=L.arrow;for(let i=0;i<7;i++){const x=256+(i-3)*62,y=150+Math.abs(i-3)*80;g.beginPath();g.moveTo(x,y-46);g.lineTo(x+15,y+30);g.lineTo(x,y+16);g.lineTo(x-15,y+30);g.fill()}});
 const floor=new THREE.MeshPhysicalMaterial({map:lane,roughness:L.rough,clearcoat:1,clearcoatRoughness:.08,envMapIntensity:L.env*.7});
 const gut=M(L.gutter,{side:THREE.DoubleSide,roughness:.5}),cap=M(L.cap,!day?{emissive:L.cap,emissiveIntensity:1.6}:{});
 for(const x of [-12.4,-6.2,0,6.2,12.4]){
  let fg=new THREE.PlaneGeometry(4.2,27);
  if(solo==='trapdoor'&&!x){const sh=new THREE.Shape([[-2.1,-13.5],[2.1,-13.5],[2.1,13.5],[-2.1,13.5]].map(q=>new THREE.Vector2(...q)));sh.holes.push(new THREE.Path([[-HOLE,HOLE_AT-HOLE],[-HOLE,HOLE_AT+HOLE],[HOLE,HOLE_AT+HOLE],[HOLE,HOLE_AT-HOLE]].map(q=>new THREE.Vector2(...q))));fg=new THREE.ShapeGeometry(sh);const q=fg.attributes.position,u=fg.attributes.uv;for(let i=0;i<q.count;i++)u.setXY(i,(q.getX(i)+2.1)/4.2,(q.getY(i)+13.5)/27)}
  const f=mesh(fg,floor,V(x,0,8.8),s);f.rotation.x=-Math.PI/2;f.castShadow=false;
  const a=mesh(new THREE.PlaneGeometry(4.2,5),new THREE.MeshBasicMaterial({map:arrows,transparent:true}),V(x,.004,10.5),s);a.rotation.x=-Math.PI/2;a.castShadow=false;
  for(const k of [-1,1]){const q=mesh(new THREE.CylinderGeometry(.42,.42,27,20,1,true,0,Math.PI),gut,V(x+k*2.52,.02,8.8),s);q.rotation.set(Math.PI/2,0,-Math.PI/2);q.castShadow=false}
  mesh(new THREE.BoxGeometry(.16,.1,27),cap,V(x+3.1,.03,8.8),s);
  if(x)for(let r=0;r<4;r++)for(let i=0;i<=r;i++)mesh(G.pin,white,V(x+(i-r/2)*1.2,0,-r*1.04),s);
 }
 const under=mesh(new THREE.PlaneGeometry(40,28),gut,V(0,-.44,8.6),s);under.rotation.x=-Math.PI/2;
 // the wall above the pins, and the dark pit under it
 const mural=canvas(2048,384,(g,w,h)=>{g.fillStyle=L.wall;g.fillRect(0,0,w,h);const cs=L.stars;
  for(let i=0;i<26;i++){g.fillStyle=cs[i%4];star(g,(i+.5)*w/26+rnd(-20,20),rnd(50,h-60),rnd(18,75),L.points||(day?8:4),L.points===5?.42:.18)}
  g.fillStyle=cs[1];g.fillRect(0,h-16,w,16);g.fillStyle=cs[0];g.fillRect(0,h-30,w,9)});
 const wallM=new THREE.MeshStandardMaterial({map:mural,emissiveMap:mural,emissive:'#fff',emissiveIntensity:day?.35:.8,roughness:.7}),wall=mesh(new THREE.PlaneGeometry(38,5.6),wallM,V(0,5.05,-4.5),s);wall.castShadow=false;
 mesh(new THREE.PlaneGeometry(38,5),new THREE.MeshBasicMaterial({color:L.pit}),V(0,.5,-7),s);
 const pit=mesh(new THREE.PlaneGeometry(38,4),new THREE.MeshBasicMaterial({color:L.pit}),V(0,-.9,-6.4),s);pit.rotation.x=-Math.PI/2;
 for(const x of [-9.3,-3.1,3.1,9.3])mesh(new THREE.BoxGeometry(.22,2.3,3.4),M(L.wall),V(x,1.1,-3.6),s);
 // light
 s.add(new THREE.HemisphereLight('#ffffff',L.wall,day?.9:.45));
 const key=new THREE.DirectionalLight('#fff4e0',L.key);key.position.set(-4,9,7);key.target.position.set(0,0,-1.5);key.castShadow=true;key.shadow.mapSize.set(2048,2048);Object.assign(key.shadow.camera,{left:-6,right:6,top:7,bottom:-7,near:1,far:24});key.shadow.bias=-.0004;key.shadow.normalBias=.02;s.add(key,key.target);
 for(const [c,x] of [[L.rimA,-4],[L.rimB,4]]){const p=new THREE.PointLight(c,L.rim,14);p.position.set(x,3,-3);s.add(p)}
 const fireL=new THREE.PointLight('#ff8a2a',0,16,1.6);s.add(fireL);
 // wizards
 const hatFor=cols.map(col=>{const tex=canvas(256,128,(g,w,h)=>{g.fillStyle=col;g.fillRect(0,0,w,h);g.fillStyle='#ffd95a';for(let i=0;i<7;i++)star(g,18+i*37,30+(i%2)*56,13)});return{col,top:M('#ffffff',{map:tex,roughness:.6,clearcoat:.2}),plain:M(col,{roughness:.6,clearcoat:.2})}});
 const gold=M('#ffd048',{metalness:.7}),black=M('#17121c'),bandM=M(L.band),beards=['#f4f1ea','#b9b4ad','#7a4b2a'].map(c=>M(c,{roughness:.85,clearcoat:0})),eyeW=M('#ffffff',{roughness:.1});
 const pins=[];
 for(let r=0;r<(solo?1:4);r++)for(let i=0;i<=r;i++){
  const n=pins.length,H=hatFor[n%hatFor.length],hatM=H.top,hatP=H.plain;
  const root=new THREE.Group(),b=new THREE.Group();b.position.y=-.75;root.add(b);root.position.set((i-r/2)*1.2,.75,-r*1.04);s.add(root);
  mesh(G.pin,white,null,b);for(const y of [.93,.995]){const t=mesh(G.band,bandM,V(0,y,0),b);t.rotation.x=Math.PI/2}
  const eyes=[-1,1].map(k=>{const e=new THREE.Group();e.position.set(k*.088,1.25,.175);const w=mesh(G.small,eyeW,null,e);w.scale.setScalar(.088);const p=mesh(G.small,black,V(0,0,.062),e);p.scale.set(.042,.046,.034);b.add(e);e.userData.p=p;return e});
  const brows=[-1,1].map(k=>{const q=mesh(new THREE.CapsuleGeometry(.016,.08,4,8),black,V(k*.09,1.365,.235),b);q.rotation.z=Math.PI/2+k*.3;return q});
  const mouth=mesh(G.small,black,V(0,1.1,.185),b);mouth.scale.set(.035,.02,.02);
  if(!solo&&n%3!==1){const q=mesh(G.beard,beards[n%3===0?n%2:2],V(0,.93,.17),b);q.rotation.x=-.16;q.scale.set(1.1,1,.75)}
  const hands=[-1,1].map(k=>{const h=mesh(G.small,hatP,V(k*.46,.62,.1),b);h.scale.setScalar(.1);return h});
  let wand=null;if(!n&&!solo){wand=mesh(new THREE.CylinderGeometry(.018,.024,.5,8),M('#6b3d1c'),null,b);const t=mesh(G.small,gold,V(0,.27,0),wand);t.scale.setScalar(.045)}
  const hat=new THREE.Group();hat.position.set(0,1.38,0);if(!solo)b.add(hat);mesh(G.brim,hatP,null,hat);mesh(G.cone,hatM,V(0,.16,0),hat);const tp=new THREE.Group();tp.position.y=.3;tp.rotation.set(.1,0,rnd(-.7,.7));mesh(G.tip,hatP,V(0,.14,0),tp);hat.add(tp);const buckle=mesh(new THREE.TorusGeometry(.222,.022,8,30),gold,V(0,.045,0),hat);buckle.rotation.x=Math.PI/2;hat.rotation.set(-.08,0,rnd(-.12,.12));
  pins.push({root,b,eyes,brows,mouth,hands,hat,wand,home:root.position.clone(),n,ph:rnd(0,6),loose:false,col:H.col,v:V(0,0,0),w:V(0,0,0),r:.27,h:.75});
 }
 // the ball
 const ballTex=canvas(512,256,(g,w,h)=>{g.fillStyle=L.you;g.fillRect(0,0,w,h);for(let i=0;i<46;i++){g.strokeStyle=i%2?'rgba(255,240,200,.35)':'rgba(40,0,10,.35)';g.lineWidth=rnd(3,14);g.beginPath();let x=rnd(0,w),y=rnd(0,h);g.moveTo(x,y);g.bezierCurveTo(x+rnd(-90,90),y+rnd(-60,60),x+rnd(-90,90),y+rnd(-60,60),x+rnd(-140,140),y+rnd(-70,70));g.stroke()}});
 const ball=new THREE.Group(),bm=mesh(G.ball,M('#fff',{map:ballTex,emissive:'#ff5a10',emissiveIntensity:.18}),null,ball);bm.scale.setScalar(.52);
 for(const [x,y] of [[-.12,.13],[.12,.13],[0,-.1]]){const h=mesh(G.small,black,V(x,y,.475),ball);h.scale.set(.07,.07,.05)}s.add(ball);
 // sparks and smoke
 const mk=(n,add)=>{const g=new THREE.BufferGeometry(),a={position:3,aColor:4,aSize:1};for(const k in a)g.setAttribute(k,new THREE.BufferAttribute(new Float32Array(n*a[k]),a[k]));
  const p=new THREE.Points(g,new THREE.ShaderMaterial({uniforms:{uH:{value:300}},transparent:true,depthWrite:false,blending:add?THREE.AdditiveBlending:THREE.NormalBlending,vertexShader:'uniform float uH;attribute vec4 aColor;attribute float aSize;varying vec4 c;void main(){c=aColor;vec4 m=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*m;gl_PointSize=aSize*projectionMatrix[1][1]*uH/-m.z;}',fragmentShader:'varying vec4 c;void main(){float d=length(gl_PointCoord-.5)*2.;float a=smoothstep(1.,0.,d);gl_FragColor=vec4(c.rgb,c.a*a);}'}));p.frustumCulled=false;s.add(p);return{p,n,list:[]}};
 const fire=mk(1400,true),smoke=mk(260,false);
 const cam=new THREE.PerspectiveCamera(40,1.6,.05,80);
 return{L,s,pins,floorM:floor,under,ball,bm,fire,smoke,cam,fireL,hats:[],pm,cols,mural:wallM};
}
const puff=(P,p,v,life,size,c,o={})=>{if(P.list.length<P.n)P.list.push({p:p.clone(),v,life,max:life,size,c:new THREE.Color(c),g:0,grow:1,...o})};
function flow(P,dt){const a=P.p.geometry.attributes;P.list=P.list.filter(q=>(q.life-=dt)>0);P.list.forEach((q,i)=>{q.v.y-=q.g*dt;q.p.addScaledVector(q.v,dt);const k=q.life/q.max;a.position.setXYZ(i,q.p.x,q.p.y,q.p.z);a.aColor.setXYZW(i,q.c.r,q.c.g,q.c.b,(q.a||1)*Math.min(1,k*1.6));a.aSize.setX(i,q.size*mix(q.grow,1,k))});P.p.geometry.setDrawRange(0,P.list.length);for(const k in a)a[k].needsUpdate=true}
// ---------- tumbling: a light rigid body, enough for pins and hats
let up,q0;
function tumble(o,dt){const r=o.root;o.v.y-=13*dt;r.position.addScaledVector(o.v,dt);const wl=o.w.length();if(wl>.01){q0.setFromAxisAngle(o.w.clone().divideScalar(wl),wl*dt);r.quaternion.premultiply(q0)}
 const u=up.clone().applyQuaternion(r.quaternion),ext=Math.abs(u.y)*o.h+Math.sqrt(1-u.y*u.y)*o.r;
 const ground=r.position.z<-4.7?-9:Math.abs(r.position.x)>2.1&&Math.abs(r.position.x)<2.95?-.36:0;
 if(r.position.y<ground+ext){r.position.y=ground+ext;if(o.v.y<0)o.v.y*=-.36;o.v.x*=1-2.2*dt*(o.v.y<1?3:1);o.v.z*=1-2.2*dt*(o.v.y<1?3:1);o.w.multiplyScalar(1-4*dt);
  if(!o.hat2){const lean=V(u.x,0,u.z);if(lean.lengthSq()<.02)lean.set(.2,0,-.2);const ax=up.clone().cross(lean.normalize());o.w.addScaledVector(ax,Math.abs(u.y)*Math.sign(u.y||1)*16*dt)}else{q0.setFromUnitVectors(u,up);r.quaternion.premultiply(new THREE.Quaternion().slerp(q0,clamp(6*dt)))}}
}
function popHat(p,v){const h=p.hat;if(h.parent!==p.b)return;W.s.attach(h);const root=h;W.hats.push({root,v,w:V(rnd(-9,9),rnd(-6,6),rnd(-9,9)),r:.3,h:.05,hat2:true})}
// A standing wizard: chats while calm, stares and hugs his cheeks when afraid. hop: when he jumps; cast: the front one tries a spell
function pose(p,s,fear,hop=-9,cast=false){
  const {home:h}=p,fire=W.fire,j=s*30+p.ph*9;
  let sx=1,tilt=Math.sin(s*3.2+p.ph)*.06*(1-fear),ex=Math.sin(s*2.1+p.ph)*.028*(1-fear),ey=0;
  const jump=Math.max(0,1-Math.abs(s-hop)/.13)*.22;
  p.root.position.set(h.x+Math.sin(j)*.012*fear,h.y+jump,h.z);p.b.rotation.z=tilt;p.b.scale.set(1-jump*.3,1+jump*.5,1-jump*.3);
  p.eyes.forEach(e=>{e.scale.setScalar(1+.28*fear);e.userData.p.position.set(ex,ey+.006*Math.sin(j*1.7)*fear,.062);e.userData.p.scale.setScalar(mix(.044,.028,fear))});
  p.brows.forEach((q,k)=>{q.position.y=1.365+.07*fear;q.rotation.z=Math.PI/2+(k?1:-1)*mix(.1,-.45,fear)});
  const talk=Math.abs(Math.sin(s*9+p.ph*3))*(p.n%3===0?1:.2)*(1-fear);p.mouth.scale.set(mix(.045,.05,fear),mix(.012+.03*talk,.055,fear),.02);
  p.hands.forEach((q,k)=>{const d=k?1:-1;q.position.set(d*mix(.46,.27,fear),mix(.62+.05*Math.sin(s*4+p.ph+k),1.08,fear),mix(.12,.22,fear))});
  if(p.wand&&cast){const g=ease((s-.95)/.15);p.hands[1].position.set(.42,mix(1.08,.85,g),.4*g+.1);p.wand.position.copy(p.hands[1].position).add(V(0,.16,.06));p.wand.rotation.x=.5*g+.1;if(s>1.0&&s<1.14)for(let i=0;i<3;i++)puff(fire,V(.45,1.2,.65).add(h).setY(1.2),V(rnd(-.5,.5),rnd(0,1),rnd(0,1)),.35,.1,'#9fe8ff',{g:3})}
  if(p.wand&&!cast){p.wand.position.copy(p.hands[1].position).add(V(0,.16,.06));p.wand.rotation.x=.1}
}
const confetti=()=>{for(let i=0;i<5;i++)puff(W.smoke,V(rnd(-3.4,3.4),4.4,rnd(-3,2.4)),V(rnd(-.6,.6),rnd(-1,.6),rnd(-.4,.8)),rnd(1.2,2),rnd(.16,.28),['#ffd048',W.L.you,W.cols[0],'#ffffff'][i%4],{g:2.2})};
const dust=(x,z,n=22)=>{for(let i=0;i<n;i++){const t=rnd(0,6.28);puff(W.smoke,V(x,.1,z),V(Math.cos(t)*2,rnd(.1,.7),Math.sin(t)*2),rnd(.4,.8),.5,'#fff1da',{a:.5,grow:2.2})}};
const HIT=2.34,LAST=9;// the last wizard stands in the back corner
function stepBall(s,dt){
 const {pins,ball,bm,fire,smoke,fireL}=W,cmd=W.kind==='commander';
 // ball
 const rolling=s>(cmd?2:1.15),z=cmd?(rolling?6-(s-2)*16:6):17-(s-1.15)*14.2;ball.visible=(rolling||(cmd&&s>.72))&&z>-8;ball.position.set(rolling?Math.sin(s*2)*.05:0,.52,z);ball.rotation.x=cmd?-Math.pow(clamp((s-1.72)/.28),2)*9-(6-z)/.52:-(17-z)/.52;
 if(cmd){// the commander's ball drops in, shows its face, spins up and goes
  const fall=clamp((s-.72)/.3),drop=(1-fall*fall)*7,hop=s>1.02&&s<1.36?Math.sin((s-1.02)/.34*Math.PI)*.38:0,sq=Math.max(0,1-Math.abs(s-1.04)/.07)*.28;ball.position.y=.52+drop+hop-sq*.3;ball.scale.set(1+sq*.7,1-sq,1+sq*.7);
  if(s>1.02&&!W.thud){W.thud=true;dust(0,6,40);for(let i=0;i<60;i++){const t=rnd(0,6.28);puff(fire,V(0,.2,6),V(Math.cos(t)*rnd(1,5),rnd(1,6),Math.sin(t)*rnd(1,5)),rnd(.4,1),rnd(.1,.28),i%2?'#ffd048':W.L.you,{g:8})}}
  if(s>1.6&&s<2)for(let i=0;i<7;i++)puff(fire,V(rnd(-.3,.3),rnd(.05,.5),6.3),V(rnd(-1,1),rnd(.2,2.4),rnd(2,6)),rnd(.2,.5),rnd(.2,.55),['#ff5a0c','#ffb52e'][i%2],{a:.5,grow:.3});
  if(s<HIT+.02){W.crown.position.copy(ball.position).add(V(0,.5*ball.scale.y,0));W.crown.visible=ball.visible}
  else if(!W.crownBody){W.crownBody={root:W.crown,v:V(.35,9.5,.2),w:V(5,2,7),r:.34,h:.12,hat2:true};W.hats.push(W.crownBody)}
 }
 fireL.position.set(ball.position.x,1.1,z+.3);fireL.intensity=rolling?(z>-5?15+rnd(-4,4):0):ease((s-.55)/.6)*16;if(!rolling)fireL.position.set(0,1.6,5);if(cmd&&!rolling&&s>.7){fireL.position.set(.8,1.7,3.6);fireL.intensity=20}
 if(rolling&&z>-7){for(let i=0;i<9;i++){const a=rnd(0,6.28),b=rnd(-.4,1.4),d=V(Math.cos(a)*Math.cos(b),Math.sin(b),Math.sin(a)*Math.cos(b)).multiplyScalar(.5);puff(fire,ball.position.clone().add(d),V(d.x*1.2,rnd(.6,2.4),rnd(1,5)),rnd(.18,.5),rnd(.35,.8),['#ff3d08','#ff5a0c','#ff8a1c','#d92004'][i%4],{a:.3,grow:.3})}
  if(rnd()<.35)puff(smoke,ball.position.clone().add(V(rnd(-.2,.2),.4,.8)),V(rnd(-.2,.2),rnd(.8,1.5),rnd(.5,2)),rnd(.4,.7),.4,'#4a3b3a',{a:.16,grow:2.6})}
 // scorch line and embers on the lane
 if(rolling&&z>-4)puff(fire,V(ball.position.x+rnd(-.2,.2),.04,z+.4),V(0,rnd(.1,.6),0),rnd(.4,1),rnd(.1,.22),'#ff7a1a',{a:.9});
 // wizards
 for(const p of pins){
  const {home:h}=p;
  if(!p.loose&&(cmd||p.n!==LAST)&&s>HIT&&z<h.z+.62+Math.abs(h.x)*.35){p.loose=true;const side=h.x?Math.sign(h.x):(p.n%2?1:-1);p.v.set(side*rnd(1.2,4.2)+h.x*.7,rnd(2.6,6.6),-rnd(1.5,6.2)*(p.n%4===2?-.45:1));p.w.set(rnd(-9,-3),rnd(-5,5),-side*rnd(4,11));
   popHat(p,V(p.v.x*.5+rnd(-1,1),rnd(5,8.5),rnd(-1.5,3.4)));for(let i=0;i<26;i++)puff(fire,V(h.x,rnd(.3,1.2),h.z+.3),V(rnd(-5,5),rnd(0,6),rnd(-3,5)),rnd(.3,.9),rnd(.14,.4),i%3?'#ffb52e':p.col,{g:7});for(let i=0;i<5;i++)puff(smoke,V(h.x,.7,h.z+.2),V(rnd(-1.5,1.5),rnd(.2,1.6),rnd(-1,1)),rnd(.6,1.2),.5,'#fff1da',{a:.3,grow:2.2})}
  if(p.loose){tumble(p,dt);p.eyes.forEach((e,k)=>{e.userData.p.position.x=.03*Math.cos(s*22+k);e.userData.p.position.y=.03*Math.sin(s*22+k)});p.mouth.scale.set(.05,.06,.03);continue}
  // standing: chat, notice, panic
  pose(p,s,cmd?ease((s-.42)/.25):ease((s-.6)/.25)*(p.n===LAST?1-ease((s-3.45)/.3):1),cmd?.55:.72,!cmd);
  if(!cmd&&p.n===LAST&&s>3.2){// the survivor: opens his eyes, sighs with relief, then tips over anyway
   const calm=ease((s-3.45)/.3),wipe=ease((s-3.7)/.12)*(1-ease((s-4.15)/.12));p.brows.forEach(q=>q.rotation.z=Math.PI/2);p.eyes.forEach(e=>{e.userData.p.position.x=mix(-.03,.0,calm);e.scale.y=1.28-.5*wipe-.28*calm});
   p.mouth.scale.set(.06,mix(.05,.018,calm),.02);const hd=p.hands[1];hd.position.set(mix(.4,-.12+.34*ease((s-3.75)/.35),wipe),mix(.62,1.42,wipe),mix(.12,.3,wipe));p.hands[0].position.set(-.44,.6,.12);
   if(s>3.72&&s<3.78)for(let i=0;i<2;i++)puff(smoke,V(h.x,1.1,h.z+.3),V(rnd(-.1,.1),.1,rnd(.6,1)),.5,.22,'#ffffff',{a:.6,grow:2});
   const f=clamp((s-4.42)/.5),wob=ease((s-4.18)/.1)*Math.sin((s-4.18)*30)*.05*(1-f),a=-(f*f)*Math.PI/2+wob;
   if(s>4.42){p.eyes.forEach(e=>{e.scale.setScalar(1.35)});p.hands.forEach((q,k)=>q.position.set((k?1:-1)*.52,.85+.25*Math.sin(s*40+k*3),.1))}
   const land=Math.max(0,1-Math.abs(s-5.0)/.09)*.07;p.root.rotation.set(-a,0,0);// falls towards us
   p.root.position.set(h.x,Math.max(.27,Math.cos(a)*.75)+land,h.z-Math.sin(a)*.75);
   if(s>4.92&&!W.landed){W.landed=true;popHat(p,V(-.5,4.6,1.4));for(let i=0;i<22;i++){const t=rnd(0,6.28);puff(smoke,V(h.x,.1,h.z+.8),V(Math.cos(t)*2,rnd(.1,.7),Math.sin(t)*2),rnd(.4,.8),.5,'#fff1da',{a:.5,grow:2.2})}}
  }
 }
 const L9=pins[LAST].home;if(!cmd)for(const o of W.hats)if(o.root!==pins[LAST].hat){const q=o.root.position,dx=q.x-L9.x,dz=q.z-L9.z,d=Math.hypot(dx,dz);if(d<.75&&q.y<1.9){q.x=L9.x-.75*Math.abs(dx/(d||1))-.05;q.z=L9.z+dz/(d||1)*.75}}
 W.hats.forEach(o=>tumble(o,dt));flow(fire,dt);flow(smoke,dt);
}
const greenOf=()=>W.L.night?'#7dff2a':'#8edb1f';
// ---------- commander damage: the ball wears the commander's face and a crown
function loadArt(src){return new Promise(ok=>{if(!src)return ok(null);const im=new Image();im.crossOrigin='anonymous';const t=setTimeout(()=>ok(null),1500);im.onload=()=>{clearTimeout(t);ok(im)};im.onerror=()=>{clearTimeout(t);ok(null)};im.src=src.replace(/\/(normal|large|small)\//,'/art_crop/')+(/^https?:/.test(src)?(src.includes('?')?'&':'?')+'ko=1':'')})}
function makeCrown(){const gold=new THREE.MeshPhysicalMaterial({color:'#ffc93c',metalness:.75,roughness:.22,clearcoat:.8,envMapIntensity:W.L.env*1.3}),crown=new THREE.Group();mesh(new THREE.CylinderGeometry(.34,.31,.14,32,1,true),gold,V(0,.05,0),crown);gold.side=THREE.DoubleSide;
 for(let i=0;i<7;i++){const a=i/7*Math.PI*2,x=Math.sin(a)*.335,z=Math.cos(a)*.335;mesh(new THREE.ConeGeometry(.085,.24,4),gold,V(x,.22,z),crown).rotation.y=a;mesh(G.small,new THREE.MeshPhysicalMaterial({color:['#ff3b4e','#3b8cff','#36d86b'][i%3],roughness:.1,clearcoat:1}),V(x,.35,z),crown).scale.setScalar(.042)}
 return crown}
function setupCommander(){
 const im=W.picture;
 const face=canvas(512,512,(g,w,h)=>{g.beginPath();g.arc(256,256,250,0,7);g.fillStyle='#ffc93c';g.fill();g.save();g.beginPath();g.arc(256,256,222,0,7);g.clip();
  if(im){const k=Math.max(w/im.width,h/im.height);g.drawImage(im,(w-im.width*k)/2,(h-im.height*k)/2,im.width*k,im.height*k)}
  else{const q=g.createRadialGradient(256,200,20,256,256,260);q.addColorStop(0,'#fff3c4');q.addColorStop(.5,W.L.you);q.addColorStop(1,'#16060c');g.fillStyle=q;g.fillRect(0,0,w,h);g.fillStyle='#ffd95a';g.beginPath();for(const [x,y] of [[120,340],[96,170],[186,250],[256,130],[326,250],[416,170],[392,340]])g.lineTo(x,y);g.fill();g.fillRect(120,356,272,34)}
  g.restore()});
 const cap=mesh(new THREE.SphereGeometry(.528,40,30,Math.PI*1.5-.92,1.84,Math.PI/2-.92,1.84),new THREE.MeshPhysicalMaterial({map:face,transparent:true,roughness:.25,clearcoat:1,envMapIntensity:W.L.env*.6}),null,W.ball);cap.castShadow=false;
 for(const h of W.ball.children)if(h!==cap&&h!==W.bm)h.visible=false; // the art goes where the finger holes were
 const crown=W.crown=makeCrown();
 W.s.add(crown);crown.visible=false;
 // the other end of the alley, for the close-up
 const far=new THREE.Mesh(new THREE.PlaneGeometry(46,9),W.mural.clone());far.material.fog=false;far.material.color.set('#9a9a9a');far.position.set(0,4.4,21);far.rotation.y=Math.PI;W.s.add(far);
}
function shotCommander(s){
 if(s<.78){const k=ease(s/.78);return{p:V(mix(1.5,.6,k),1.2,mix(4.2,3.5,k)),t:V(0,mix(1,1.15,k),-.8),f:40}}
 if(s<2.03){const k=ease((s-.78)/1.2),sh=.09*Math.max(0,1-Math.abs(s-1.08)/.2);return{p:V(mix(1.1,.5,k),mix(.75,.6,k),mix(2.7,3.5,k)),t:V(0,mix(1.05,.72,k),6),f:mix(46,38,k),sh:sh+.02*clamp((s-1.7)/.2)}}
 return shot(s<3.2?Math.max(2.2,s):s+1.7)}
// ---------- poison: nine are down already, and the last one doesn't feel so good
const LYING=[[-1.5,.45,.5],[1.55,.3,-.5],[-1.35,-1.35,1.9],[1.5,-1.3,2.6],[-.3,-2.3,1.4],[.95,-2.9,.25],[-1.6,-2.9,-.6],[-.7,-3.8,1.7],[1.55,-3.95,1.2]];
function setupPoison(){
 const tox=W.tox=greenOf(),goo=W.goo=new THREE.MeshPhysicalMaterial({color:tox,roughness:.08,clearcoat:1,envMapIntensity:W.L.env,emissive:tox,emissiveIntensity:W.L.night?.35:.08});
 const sick=W.pins[0].b.children[0].material.clone();sick.color.set('#c4e58a');W.ball.visible=false;W.puddles=[];
 const puddle=(x,z,r)=>{const m=mesh(new THREE.CircleGeometry(1,40),goo,V(x,.008+W.puddles.length*.0006,z),W.s),q=m.geometry.attributes.position;for(let i=1;i<q.count;i++){const a=(i-1)/(q.count-2)*Math.PI*2,k=1+.13*Math.sin(a*3+x)+.08*Math.sin(a*5+z);q.setXY(i,q.getX(i)*k,q.getY(i)*k)}m.rotation.x=-Math.PI/2;m.scale.setScalar(r);m.castShadow=false;W.puddles.push(m);return m};
 W.pins.forEach((p,i)=>{if(!i)return;const [x,z,a]=LYING[i-1];p.b.children[0].material=sick;p.root.position.set(x,.27,z);p.root.rotation.set(0,a,0);p.root.rotateX(Math.PI/2);p.eyes.forEach(e=>{e.scale.y=.25});p.mouth.scale.set(.05,.05,.02);p.root.updateMatrixWorld(true);puddle(x+Math.sin(a)*.3,z+Math.cos(a)*.3,rnd(.5,.75));
  W.s.attach(p.hat);p.hat.position.set(clamp(x+Math.sin(a)*1.15,-1.9,1.9),.05,z+Math.cos(a)*1.15);p.hat.rotation.set(0,rnd(0,6),rnd(-.1,.1))});
 // he turns green from the top down
 const p=W.pins[0],m=p.b.children[0].material.clone();W.cut={value:2};m.onBeforeCompile=q=>{q.uniforms.uCut=W.cut;q.uniforms.uTox={value:new THREE.Color(tox)};q.vertexShader='varying vec3 vP;\n'+q.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nvP=position;');q.fragmentShader='varying vec3 vP;uniform float uCut;uniform vec3 uTox;\n'+q.fragmentShader.replace('#include <color_fragment>','#include <color_fragment>\nfloat kT=smoothstep(uCut-.03,uCut+.03,vP.y+.07*sin(atan(vP.x,vP.z)*6.));diffuseColor.rgb=mix(diffuseColor.rgb,uTox,kT*.9);')};
 p.b.children[0].material=m;p.home.set(0,.75,-.3);
 W.drop=mesh(G.small,goo,V(0,9,-.3),W.s);W.drop.scale.set(.13,.17,.13);W.last=puddle(0,.7,.001);
}
function stepPoison(s,dt){
 const {pins,smoke,tox,fireL}=W,p=pins[0],h=p.home;fireL.color.set(tox);fireL.position.set(-.9,1.5,1.6);fireL.intensity=s>2&&s<3.7?7*ease((s-2)/.3):2.5;
 if(rnd()<.3){const q=LYING[Math.floor(rnd(0,8.99))];puff(smoke,V(q[0]+rnd(-.4,.4),.05,q[1]+rnd(-.4,.4)),V(0,rnd(.3,.8),0),rnd(.6,1.3),rnd(.07,.16),tox,{a:.75})}
 if(!W.landed){pose(p,s,0);const up=ease((s-1.35)/.2)*(1-ease((s-2.05)/.1)),ill=ease((s-2.1)/.3),burp=Math.max(0,1-Math.abs(s-1.02)/.12);
  p.hands.forEach((q,k)=>q.position.set((k?1:-1)*mix(.27,.34,ill),mix(.58,.7,up),.27));if(p.wand)p.wand.visible=false;
  p.eyes.forEach((e,k)=>{e.scale.set(1+.25*ill,mix(mix(.62,1.25,up),1.3,ill),1+.25*ill);const a=s*15*(k?1:-1);e.userData.p.position.set(.034*Math.cos(a)*ill,mix(-.012,.04,up)*(1-ill)+.034*Math.sin(a)*ill,.062);e.userData.p.scale.setScalar(mix(.044,.036,ill))});
  p.brows.forEach((q,k)=>{q.rotation.z=Math.PI/2+(k?-1:1)*.35;q.position.y=1.375+.05*up});
  p.mouth.scale.set(.03+.045*burp+.03*ill*Math.abs(Math.sin(s*8)),.014+.065*burp+.03*ill,.02);const bz=1+.12*burp+.06*ill*Math.sin(s*11);p.b.scale.set(bz,1/bz,bz);
  if(s>1&&!W.burped){W.burped=true;for(let i=0;i<9;i++)puff(smoke,V(rnd(-.04,.04),1.1,h.z+.26),V(rnd(.3,1.1),rnd(.1,.8),rnd(.1,.6)),rnd(.6,1.1),rnd(.05,.12),tox,{a:.85,grow:1.5})}
  // the tenth counter
  const d=clamp((s-1.68)/.34);W.drop.visible=s>1.68&&s<2.02;W.drop.position.set(0,mix(5,1.95,d*d),h.z);
  if(s>2.02&&!W.splat){W.splat=true;for(let i=0;i<46;i++){const t=rnd(0,6.28);puff(smoke,V(0,1.9,h.z),V(Math.cos(t)*rnd(.6,2.6),rnd(.4,3),Math.sin(t)*rnd(.6,2.6)),rnd(.5,1),rnd(.07,.2),tox,{g:9})}}
  W.cut.value=mix(1.6,-.15,ease((s-2.06)/.95));
  const f=clamp((s-3.12)/.46),wob=Math.sin(s*mix(2.4,8.5,ill))*mix(.05,.17,ill)*(1-f),a=-f*f*Math.PI/2; // out cold, towards us
  p.root.rotation.set(-a,0,wob);p.b.rotation.z=0;p.root.position.set(h.x-Math.sin(wob)*.75,Math.max(.27,Math.cos(a)*Math.cos(wob)*.75),h.z-Math.sin(a)*.75);
  if(f>=1){W.landed=s;popHat(p,V(.5,4.4,1.2));dust(0,1,14);for(let i=0;i<60;i++){const t=rnd(0,6.28);puff(smoke,V(Math.cos(t)*.4,.1,.9),V(Math.cos(t)*rnd(.5,3.6),rnd(.8,4),Math.sin(t)*rnd(.5,3)),rnd(.5,1.1),rnd(.09,.26),tox,{g:9})}}
 }else W.last.scale.setScalar(.05+1.05*ease((s-W.landed)/.6));
 W.hats.forEach(o=>tumble(o,dt));flow(W.fire,dt);flow(smoke,dt)}
function shotPoison(s){
 if(s<1.33){const k=ease(s/1.33);return{p:V(mix(-2.5,-.7,k),mix(.55,1.15,k),mix(3.3,2.6,k)),t:V(mix(-.5,0,k),mix(.4,.95,k),-.6),f:mix(46,38,k)}}
 if(s<2.12){const k=ease((s-1.33)/.7);return{p:V(.5,mix(.75,.8,k),mix(2.6,2.4,k)),t:V(0,mix(1.25,1.8,k),-.3),f:56}}
 if(s<3.62){const k=ease((s-2.12)/1.4);return{p:V(mix(.25,-.25,k),mix(1.25,1.35,k),mix(2.5,3.7,k)),t:V(0,mix(1.1,.85,k),-.2),f:42}}
 const k=ease((s-3.62)/1.5);return{p:V(mix(.4,-.2,k),mix(1.7,2.3,k),mix(5,6.2,k)),t:V(0,mix(1.1,1.65,k),-2),f:46,sh:.08*Math.max(0,1-(s-3.62)/.3)}}
// ---------- milled out: the library blows away, he reaches for a card, and the faint takes everybody down
function setupMill(){
 W.ball.visible=false;const L=W.L,stone=new THREE.MeshPhysicalMaterial({color:'#d9d2c4',roughness:.55,envMapIntensity:L.env}),x=1.02,z=.5;W.ped=V(x,.86,z);
 mesh(new THREE.CylinderGeometry(.2,.24,.7,24),stone,V(x,.42,z),W.s);mesh(new THREE.BoxGeometry(.62,.09,.76),stone,V(x,.045,z),W.s);mesh(new THREE.BoxGeometry(.62,.09,.76),stone,V(x,.815,z),W.s);
 const back=canvas(200,280,(g,w,h)=>{g.fillStyle='#1a1016';g.fillRect(0,0,w,h);g.fillStyle=W.cols[0];g.fillRect(12,12,w-24,h-24);g.fillStyle='#1a1016';g.beginPath();g.ellipse(100,140,66,98,0,0,7);g.fill();g.fillStyle='#ffd95a';star(g,100,140,50,8,.35)}),m=new THREE.MeshPhysicalMaterial({map:back,roughness:.4,clearcoat:.6,envMapIntensity:L.env}),lines=canvas(64,512,(g,w,h)=>{g.fillStyle='#f6eedb';g.fillRect(0,0,w,h);g.fillStyle='#5a4638';for(let y=0;y<h;y+=17)g.fillRect(0,y,w,5)}),edge=new THREE.MeshStandardMaterial({map:lines,roughness:.7}),sides=[edge,edge,m,m,edge,edge];
 W.stack=mesh(new THREE.BoxGeometry(.42,1,.6),sides,V(x,1,z),W.s);const geo=new THREE.BoxGeometry(.42,.012,.6);W.cards=Array.from({length:30},(_,i)=>{const c=mesh(geo,sides,null,W.s);c.visible=false;c.userData={at:.3+1.35*Math.pow(i/29,.8),a:rnd(0,6),k:rnd(.8,1.3)};return c});
}
const milled=s=>W.cards.filter(c=>s>c.userData.at).length;
function stepMill(s,dt){
 const {pins,smoke,fireL,ped}=W,left=30-milled(s);fireL.color.set('#ffe7b8');fireL.position.set(1.6,2,2.6);fireL.intensity=5;
 W.stack.visible=left>0;W.stack.scale.y=Math.max(.012,left*.012);W.stack.position.y=ped.y+left*.006;
 for(const c of W.cards){const {at,a,k}=c.userData,u=(s-at)/1.15;c.visible=u>0&&u<1;if(!c.visible)continue;const w=u*7*k+a*.15,rad=.15+u*1.5;c.position.set(ped.x-u*1.5+Math.cos(w)*rad-Math.cos(a*.15)*.15,ped.y+.35*(1-u)+u*u*4.6,ped.z-u*1.4+Math.sin(w)*rad-Math.sin(a*.15)*.15);c.rotation.set(u*9*k,w*1.4,u*6)}
 if(s>.3&&s<1.7&&rnd()<.5)puff(smoke,V(ped.x+rnd(-.3,.3),1.1,ped.z+rnd(-.3,.3)),V(rnd(-1.4,.2),rnd(1,3),rnd(-1,.4)),rnd(.4,.8),.12,'#ffffff',{a:.5});
 for(const p of pins){const h=p.home;
  if(!p.loose&&p.n&&s>3.2+(-h.z/1.04)*.16+Math.abs(h.x)*.05){p.loose=true;p.v.set(h.x*.6+rnd(-.5,.5),rnd(.8,1.9),-rnd(1.7,3));p.w.set(-rnd(3.5,6),rnd(-2,2),-h.x*1.4);popHat(p,V(h.x*.5+rnd(-.5,.5),rnd(3.4,5),-rnd(0,1)))}
  if(p.loose){tumble(p,dt);p.eyes.forEach(e=>e.scale.setScalar(1.3));continue}
  const worry=ease((s-.55)/.3);pose(p,s,worry*(p.n?1:1-ease((s-1.75)/.15)),.62);
  const look=worry*(1-ease((s-1.75)/.2));p.eyes.forEach(e=>{e.userData.p.position.x+=.026*look*(p.n?Math.sign(1-h.x):1);e.userData.p.position.y+=.022*look});
  if(p.n)continue;if(p.wand)p.wand.visible=false;
  // reaches over, pats the empty stand twice, looks at us
  const reach=ease((s-1.8)/.2)*(1-ease((s-2.5)/.14)),turn=ease((s-1.8)/.2)*(1-ease((s-2.5)/.12)),gulp=ease((s-2.52)/.12);p.b.rotation.y=.8*turn;p.b.updateWorldMatrix(true,false);
  const pat=s>2&&s<2.5?Math.abs(Math.sin((s-2)*Math.PI/.25))*.17:0,to=p.b.worldToLocal(V(ped.x-.06,ped.y+.1+pat,ped.z+.05));p.hands[1].position.lerp(to,reach);
  p.eyes.forEach(e=>{e.userData.p.position.y-=.034*turn;e.scale.setScalar(1+.4*gulp);e.scale.y*=1-Math.max(0,1-Math.abs(s-2.7)/.05)*.9;e.userData.p.scale.setScalar(mix(.044,.024,gulp))});p.mouth.scale.set(.03+.01*gulp,.014+.03*gulp,.02);p.brows.forEach((q,k)=>{q.position.y=1.365+.08*gulp;q.rotation.z=Math.PI/2+(k?-1:1)*.45*gulp});
  const f=clamp((s-2.86)/.5),a=-(f*f)*1.5;p.root.rotation.set(a,0,0);p.root.position.set(h.x,Math.cos(a)*.75+.02,h.z+Math.sin(a)*.75);if(f>0)p.hands.forEach((q,k)=>q.position.set((k?1:-1)*.5,.95,.1));
  if(a<-1.05){p.loose=true;p.v.set(0,-.6,-2.2);p.w.set(-3,0,0);popHat(p,V(-.3,4.2,-.4));dust(0,-.8,10)}
 }
 W.hats.forEach(o=>tumble(o,dt));flow(W.fire,dt);flow(smoke,dt)}
function shotMill(s){
 if(s<1.78){const k=ease(s/1.78);return{p:V(mix(-1.7,-.6,k),mix(1.2,1.35,k),mix(4.5,4,k)),t:V(.25,mix(1.1,1.35,k),-.4),f:42}}
 if(s<2.88){const k=ease((s-1.78)/1);return{p:V(mix(.75,.55,k),1.35,mix(3.1,2.6,k)),t:V(mix(.5,.3,k),1.02,.1),f:38}}
 if(s<4.2){const k=ease((s-2.88)/1.2);return{p:V(mix(-2.7,-2.2,k),mix(1.35,1.9,k),mix(3.1,3.7,k)),t:V(.1,.7,-1.4),f:46}}
 const k=ease((s-4.2)/1.5);return{p:V(mix(.4,-.2,k),mix(1.7,2.2,k),mix(5,6,k)),t:V(0,mix(1.1,1.7,k),-2),f:46,sh:.03*Math.max(0,1-(s-4.2)/.3)}}

function shot(s){const z=W.ball.position.z;let p,t,f=40,sh=0;
 if(s<1.15){const k=ease(s/1.15);p=V(mix(-1.5,-.5,k),mix(1.35,1.1,k),mix(4.3,3.3,k));t=V(0,1,-.8)}
 else if(s<2.2){const k=ease((s-1.15)/1.05);p=V(mix(.9,.5,k),mix(1.15,1.7,k),z+mix(2.4,3.4,k));t=V(0,.75,z-4);f=mix(52,60,k);sh=.02}
 else if(s<3.35){const k=ease((s-2.2)/1.1);p=V(mix(-3.3,-2.5,k),mix(.55,1.5,k),mix(2.7,4.6,k));t=V(0,mix(.8,1.15,k),-1.2);f=mix(44,50,k);sh=.09*Math.max(0,1-(s-HIT)/.5)*(s>HIT)}
 else if(s<4.9){const k=ease((s-3.35)/1.2);p=V(1.45,mix(1.15,1.05,k),mix(.7,.15,k));t=V(1.8,1.0,-3.1);f=mix(38,34,k)}
 else{const k=ease((s-4.9)/1.6);p=V(mix(.4,-.2,k),mix(1.6,2.1,k),mix(4.6,6,k));t=V(0,mix(1.15,1.7,k),-2);f=46;sh=.07*Math.max(0,1-(s-4.9)/.3)}
return{p,t,f,sh}}
function view(s){const c=W.cam,{p,t,f,sh=0}=SC.shot(s);c.fov=f;c.aspect=W.aspect;if(c.aspect<1.45)c.fov=2*Math.atan(Math.tan(f*Math.PI/360)*1.45/c.aspect)*180/Math.PI;c.updateProjectionMatrix();c.position.copy(p).add(V(rnd(-sh,sh),rnd(-sh,sh),0));c.lookAt(t)}

let SC=null; // the scene that's playing

// ---------- the lettering, and the round opening that grows out of the loser's seat
let box=null,spans=[],from=[50,50];
function overlay(s){if(SC.small)return overlaySmall(s);const T=s-SC.text,o=ease(s/.42),cl=ease((s-SC.end+.38)/.36),k0=o*(1-cl);
 box.style.clipPath=`circle(${k0*125}% at ${mix(from[0],50,k0)}% ${mix(from[1],50,k0)}%)`;
 box.querySelector('.ko-title').style.opacity=T>0?1:0;spans.forEach((e,i)=>{const t=T-i*.05,k=back(t/.28);e.style.transform=t<=0?'scale(0)':`translateY(${(1-k)*-60+Math.sin(s*7+i*.8)*2}%) scale(${mix(2.2,1,clamp(k,0,1.2))}) rotate(${Math.sin(s*5+i)*3}deg)`});
 const n=SC.tally&&SC.tally(s),el=box.querySelector('.ko-tally');el.style.opacity=n&&T<0?1:0;if(n){if(el.firstChild.textContent!==String(n[0]))el.firstChild.textContent=n[0];el.firstChild.style.transform=`scale(${1+.5*(n[1]||0)})`}
 const k=back((T-.4)/.25);box.querySelector('.ko-sub').style.transform=`rotate(-2deg) scale(${T>.4?k:0})`}

function letters(s){const T=s-SC.text;box.querySelector('.ko-title').style.opacity=T>0?1:0;spans.forEach((e,i)=>{const t=T-i*.035,k=back(t/.24);e.style.transform=t<=0?'scale(0)':`translateY(${(1-k)*-60+Math.sin(s*7+i*.8)*2}%) scale(${mix(2.2,1,clamp(k,0,1.2))})`});
 const k=back((T-.3)/.22);box.querySelector('.ko-sub').style.transform=`rotate(-2deg) scale(${T>.3?k:0})`}
// creatures and planeswalkers play on a little alley monitor in the middle of the table
function overlaySmall(s){const a=back(s/.26),b=ease((s-SC.end+.2)/.2);box.style.transform=`translate(-50%,-50%) scale(${Math.max(.001,a*(1-b))}) rotate(${(1-clamp(a))*-9+b*6}deg)`;letters(s);
 const n=SC.tally&&SC.tally(s),el=box.querySelector('.ko-tally');el.style.opacity=n?1:0;if(n){el.firstChild.textContent=n[0];el.firstChild.style.transform=`scale(${1+.5*(n[1]||0)})`}}

// ---------- sound, made on the spot
let ac=null;
function noise(t,len,freq,q,vol,type='bandpass',to){const n=ac.createBufferSource(),b=ac.createBuffer(1,Math.ceil(ac.sampleRate*len),ac.sampleRate),d=b.getChannelData(0);for(let i=0;i<d.length;i++)d[i]=Math.random()*2-1;n.buffer=b;const f=ac.createBiquadFilter();f.type=type;f.Q.value=q;f.frequency.setValueAtTime(freq,t);to&&f.frequency.linearRampToValueAtTime(to,t+len);const g=ac.createGain();g.gain.setValueAtTime(vol,t);g.gain.exponentialRampToValueAtTime(.001,t+len);n.connect(f).connect(g).connect(ac.destination);n.start(t);return g}
function tone(t,f,len,vol,type='triangle',to){const o=ac.createOscillator(),g=ac.createGain();o.type=type;o.frequency.setValueAtTime(f,t);to&&o.frequency.exponentialRampToValueAtTime(to,t+len);g.gain.setValueAtTime(vol,t);g.gain.exponentialRampToValueAtTime(.001,t+len);o.connect(g).connect(ac.destination);o.start(t);o.stop(t+len)}
const STRIKE_CUES=[[.62,t=>tone(t,500,.18,.12,'triangle',1100)],[1.15,t=>{const g=noise(t,1.35,130,1,.01,'lowpass',420);g.gain.cancelScheduledValues(t);g.gain.setValueAtTime(.05,t);g.gain.linearRampToValueAtTime(.9,t+1.15);g.gain.linearRampToValueAtTime(.001,t+1.35)}],
 [HIT,t=>{for(let i=0;i<34;i++){const d=Math.pow(Math.random(),1.7)*1.1;noise(t+d,.09,900+Math.random()*1700,7,.9*(1-d*.6));tone(t+d,500+Math.random()*700,.07,.12*(1-d*.6))}noise(t,.5,180,1,1,'lowpass')}],[3.72,t=>noise(t,.5,900,.8,.1,'bandpass',400)],[4.42,t=>tone(t,900,.5,.1,'sine',220)],[4.93,t=>{noise(t,.12,1200,5,1);tone(t,140,.25,.5,'sine',60)}],[5.02,t=>[392,494,587,784].forEach((f,i)=>{tone(t+i*.09,f,.6,.12,'square');tone(t+i*.09,f/2,.6,.12)})]];

const boing=(t,f=500,v=.12)=>tone(t,f,.18,v,'triangle',f*2.2),crash=(t,n,v=.9)=>{for(let i=0;i<n;i++){const d=Math.pow(Math.random(),1.7)*1.1;noise(t+d,.09,900+Math.random()*1700,7,v*(1-d*.6));tone(t+d,500+Math.random()*700,.07,.12*(1-d*.6))}},fanfare=(t,notes)=>notes.forEach((f,i)=>{tone(t+i*.09,f,.6,.12,'square');tone(t+i*.09,f/2,.6,.12)}),plop=(t,f=300)=>{tone(t,f,.12,.4,'sine',f*2.6);noise(t+.03,.16,700,2,.35)};
const SCENES={
 strike:{word:'STRIKE!',text:4.96,end:6.5,rate:s=>s>HIT-.03&&s<2.72?.3:1,step:stepBall,shot,cues:STRIKE_CUES},
 commander:{word:'STRIKE!',text:3.28,end:5.1,rate:s=>s>HIT-.03&&s<2.72?.3:1,step:stepBall,shot:shotCommander,setup:setupCommander,label:'commander damage',
  tally:s=>s>1.02?[Math.min(W.total,Math.round(W.total*clamp((s-1.05)/(HIT-1.05)))),s>HIT?Math.max(0,1-(s-HIT)/.12):0]:null,
  cues:[[.4,boing],[1.02,t=>{noise(t,.6,120,1,1,'lowpass');tone(t,110,.5,.6,'sine',38);[523,659,784].forEach((f,i)=>tone(t+.12+i*.08,f,.5,.1,'square'))}],[1.7,t=>noise(t,.35,300,2,.5,'bandpass',1800)],[HIT,t=>{crash(t,42);noise(t,.6,180,1,1,'lowpass')}],[3.3,t=>fanfare(t,[392,523,659,1047])]]},
 poison:{word:'TOXIC!',text:3.66,end:5.4,step:stepPoison,shot:shotPoison,setup:setupPoison,label:'poison counters',tally:s=>s>.3?[s>2.02?10:9,s>2.02?Math.max(0,1-(s-2.02)/.25):0]:null,
  cues:[[.35,t=>plop(t,240)],[.7,t=>plop(t,330)],[1,t=>{tone(t,150,.3,.4,'sawtooth',70);noise(t,.25,300,3,.4)}],[1.68,t=>tone(t,1200,.34,.12,'sine',300)],[2.02,t=>{plop(t,180);plop(t+.1,320)}],[2.4,t=>{for(let i=0;i<6;i++)plop(t+i*.12+Math.random()*.05,200+Math.random()*250)}],[3.12,t=>tone(t,700,.45,.12,'sine',160)],[3.58,t=>{noise(t,.35,500,1,1);tone(t,120,.3,.5,'sine',50);plop(t+.15,160)}],[3.7,t=>fanfare(t,[392,370,349,262])]]},
 mill:{word:'TIMBER!',text:4.22,end:5.95,step:stepMill,shot:shotMill,setup:setupMill,label:'cards in library',tally:s=>[30-milled(s),0],
  cues:[[.3,t=>{for(let i=0;i<30;i++)noise(t+1.35*Math.pow(i/29,.8),.06,2600+Math.random()*1500,3,.4)}],[2.1,t=>{noise(t,.08,420,4,.8);noise(t+.25,.08,420,4,.8)}],[2.55,t=>tone(t,420,.22,.14,'triangle',250)],[2.86,t=>tone(t,800,.5,.1,'sine',200)],[3.25,t=>[0,.16,.3,.46].forEach((d,i)=>crash(t+d,5+i*2,.7))],[4.24,t=>fanfare(t,[330,392,494,659])]]},
};

// ---------- running it
let renderer=null,W=null,s=0,playing=null,finish=null,noGL=false;
async function load(){
 if(THREE)return;
 const T=await import('./vendor/three.module.min.js');
 V=(x,y,z)=>new T.Vector3(x,y,z);THREE=T;G=makeG();up=V(0,1,0);q0=new T.Quaternion();
 const st=document.createElement('style');st.textContent=CSS;document.head.append(st);
}
function size(){const w=box.clientWidth,h=box.clientHeight,pr=Math.min(devicePixelRatio||1,1.75,Math.sqrt(3.2e6/(w*h||1)));renderer.setPixelRatio(pr);renderer.setSize(w,h,false);W.aspect=w/Math.max(1,h);for(const P of [W.fire,W.smoke])P.p.material.uniforms.uH.value=h*.5*pr}
function clear(){if(W){W.pm.dispose();W.s.environment?.dispose();W.s.traverse(o=>{if(o.geometry&&!Object.values(G).includes(o.geometry))o.geometry.dispose();for(const m of [o.material].flat())if(m){m.map?.dispose();m.dispose()}});W=null}if(renderer){renderer.dispose();renderer.forceContextLoss();renderer=null}box?.remove();box=null}
const css=n=>getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const seatColor=pid=>css({p:'--you',ai:'--ai',ai2:'--ai2',ai3:'--ai3'}[pid])||'#b48cff';
function seatSpot(pid){const el=document.querySelector(`.seat[data-seat="${pid}"]`)||document.getElementById(pid==='p'?'my-panel':'opp-panel'),r=el&&el.getBoundingClientRect();return r&&r.width?[clamp((r.left+r.width/2)/innerWidth)*100,clamp((r.top+r.height/2)/innerHeight)*100]:[50,40]}

// out: the seats that just lost; by: whose turn it is; sub: the line under STRIKE!
export function playKnockout({out,by,sub,kind='strike',art='',total=21,info={}}){
 if(playing)return playing;
 playing=run(out,by,sub,kind,art,total,info).catch(e=>{noGL=true;console.warn('Knockout animation:',e)}).finally(()=>{clear();playing=null;finish=null});
 return playing;
}
async function run(out,by,sub,kind,art,total,info){
 await load();SC=SCENES[kind];
 const picture=kind==='commander'||SC.small?await loadArt(art):null,pictures=info.arts?await Promise.all(info.arts.map(loadArt)):[];
 const theme=currentTheme(),base=LOOKS[theme]||LOOKS.classic,L={...base,you:seatColor(by)};
 renderer=new THREE.WebGLRenderer({antialias:true});renderer.localClippingEnabled=true;renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.05;
 box=document.createElement('div');box.id='knockout';box.className=(L.night?'night ':'')+(SC.small?'small':'');box.setAttribute('role','status');box.setAttribute('aria-label',sub);
 for(const [k,v] of [['--pop',L.pop],['--pop2',L.pop2],['--ko-n',Math.min(1,8/SC.word.length)],['--ko-w',['bowling','cosmic','pizza','arcade','meadow','refinery'].includes(theme)?400:800]])box.style.setProperty(k,v);
 box.innerHTML='<div class="ko-title"><div class="ko-word"></div><div class="ko-sub"></div></div><div class="ko-tally"><b></b><span></span></div><div class="ko-skip">Click to skip</div>';
 box.prepend(renderer.domElement);box.querySelector('.ko-word').innerHTML=[...SC.word].map(c=>`<span>${c===' '?'&nbsp;':c}</span>`).join('');spans=[...box.querySelector('.ko-word').children];box.querySelector('.ko-sub').textContent=sub;
 seed=7;from=seatSpot(out[0]);W=world(L,out.map(seatColor),SC.floor||(!!SC.small&&!SC.rack));Object.assign(W,{kind,picture,pictures,total,info});SC.setup&&SC.setup();box.querySelector('.ko-tally span').textContent=SC.label||'';if(!SC.small)box.style.clipPath='circle(0% at 50% 50%)';document.body.append(box);size();s=0;
 const cues=SC.cues.slice();
 if(knockoutSettings().sound){try{ac=ac||new AudioContext();ac.resume()}catch(e){ac=null}}
 const advance=dt=>{let left=dt;while(left>1e-6){const d=Math.min(left,1/120);left-=d;const ds=d*(SC.rate?SC.rate(s):1);s+=ds;SC.step(s,ds);if(!SC.small&&s>SC.text&&s<SC.text+.55)confetti()}while(cues.length&&cues[0][0]<=s){const q=cues.shift();if(ac&&knockoutSettings().sound)q[1](ac.currentTime+.01)}};
 const draw=()=>{view(s);renderer.render(W.s,W.cam);overlay(s)};
 const skip=e=>{e.preventDefault();e.stopPropagation();finish&&finish()};
 const key=e=>{if(['Escape','Enter',' '].includes(e.key))skip(e)};
 box.addEventListener('click',skip);addEventListener('keydown',key,true);addEventListener('resize',size);
 try{await new Promise(done=>{
  let last=0,raf=0;const guard=setTimeout(()=>finish&&finish(),20000); // a hidden window stops drawing: never hold up the game
  finish=()=>{clearTimeout(guard);cancelAnimationFrame(raf);finish=null;done()};
  const loop=t=>{const dt=last?Math.min(.05,(t-last)/1000):1/60;last=t;advance(dt);if(s>=SC.end)return finish&&finish();draw();raf=requestAnimationFrame(loop)};
  if(window.__knockoutFilm)window.__knockoutFilm({seek(t){while(s<t)advance(1/60);draw()}});else raf=requestAnimationFrame(loop);
 })}finally{removeEventListener('keydown',key,true);removeEventListener('resize',size)}
}
// The AI waits here, so nothing happens behind the animation
export const knockoutDone=()=>playing||Promise.resolve();
export const canPlay=()=>!playing&&!noGL&&!matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- called after every redraw: has someone just lost?
let seen=null,was={};
// How often a knockout gets its scene: a treat, not a routine
export const KNOCKOUT_CHANCE=0.25;
export function watchKnockouts(state){
 const now={};for(const pid of seats())now[pid]=!!state.players[pid].lost;
 const out=seen===state?Object.keys(now).filter(p=>now[p]&&!was[p]):[];
 seen=state;was=now;
 if(!out.length||playing||noGL||!knockoutSettings().on||matchMedia('(prefers-reduced-motion: reduce)').matches||Math.random()>=KNOCKOUT_CHANCE)return;
 const list=out.map((p,i)=>i?(p==='p'?'you':seatName(p)):seatNameCap(p)),why=state.players[out[0]].lost;
 const sub=(list.length>1?`${list.slice(0,-1).join(', ')} and ${list.at(-1)} are out`:`${list[0]} ${out[0]==='p'?'are':'is'} out`)+(list.length===1&&typeof why==='string'?`: ${why}`:'');
 // how they went decides the scene; two at once always share the plain strike
 let kind='strike',art='',total=21;
 if(out.length===1){
  if(/^10 poison/.test(why))kind='poison';else if(/empty library/.test(why))kind='mill';
  else if(/^21 commander damage/.test(why)){kind='commander';const [iid,n]=Object.entries(state.players[out[0]].cmdDmg||{}).sort((a,b)=>b[1]-a[1])[0]||[],c=state.cards[iid],d=c&&DB[c.def];total=Math.max(21,n||21);art=(d&&(d.faces[c.face||0]||d.faces[0]).img)||''}
 }
 playKnockout({out,sub,kind,art,total,by:out.includes(state.active)?seats().find(p=>!now[p])||'p':state.active});
}

// for moments.js
export { THREE, V, G, W, SCENES, HOLE, HOLE_AT, clamp, ease, mix, back, rnd, canvas, star, mesh, puff, flow, tumble, pose, dust, noise, tone, boing, plop, makeCrown };
