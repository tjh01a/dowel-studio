/* v2.10 回归：直壁让位 / 可装性检查 / 一键切平接口。
   核心诉求（用户实测）：点了「消除互嵌」→ 导出 3MF → 切片软件分开 → 两件扣不上。
   原因：布尔减法只保证「在位不重叠」，不保证「塞得进去」。
   本测试造一个「杯口带内唇 + 球头」的模型：贴形让位后装不进，直壁让位后能装进。 */
import * as THREE from 'three';
import {
  initManifold, analyzeContact, bvhOf, cutNormal,
  assemblyCheck, plugSilhouette, prismAlong, carveStraightWall, carveByNeed, autoCutSize,
  geoToManifold, previewCarve, planPegOnCutPlane,
} from './src/geom.js';

const wasm = await initManifold('./node_modules/manifold-3d/manifold.wasm');
const C = wasm.Manifold;

let pass = 0, fail = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) pass++;
  else { fail++; fails.push(name + (extra ? ' :: ' + extra : '')); }
  console.log((cond ? '  ok  ' : '  FAIL ') + name + (extra ? '  (' + extra + ')' : ''));
}

function toMesh(man, name) {
  const m = man.getMesh();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(Array.from(m.vertProperties), 3));
  g.setIndex(Array.from(m.triVerts));
  man.delete();
  const mesh = new THREE.Mesh(g);
  mesh.name = name;
  return mesh;
}

/* ---------- 造件（轴线沿 Z）：杯子（内腔 r7.5，口部一圈内唇只留 r5.5）+ 球头（赤道 r7.5 贴住内壁） ---------- */
function makeCup() {
  const R = 10, Ri = 7.5, H = 12, LipR = 5.5, LipBot = 9.5;
  let man = C.cylinder(H, R, R, 96, false);                                  // 外圆 + 实心，z 0..12
  const cav = C.cylinder(H - 3, Ri, Ri, 96, false).translate([0, 0, 3]);     // 内腔 z 3..12
  const t1 = man.subtract(cav); cav.delete(); man.delete(); man = t1;
  const lipOut = C.cylinder(H - LipBot, Ri, Ri, 96, false).translate([0, 0, LipBot]);
  const lipIn = C.cylinder(H - LipBot + 0.2, LipR, LipR, 96, false).translate([0, 0, LipBot - 0.1]);
  const lip = lipOut.subtract(lipIn); lipOut.delete(); lipIn.delete();
  const t2 = man.add(lip); lip.delete(); man.delete();
  return toMesh(t2, 'cup');
}
function makeBall() {
  let man = C.sphere(7.5, 96);
  const sc = man.scale([1, 1, 0.45]);
  man.delete();
  const mv = sc.translate([0, 0, 6.4]);
  sc.delete();
  return toMesh(mv, 'ball');
}

const cup = makeCup();
const ball = makeBall();
const vCup = geoToManifold(cup.geometry);
const cupVol = vCup.volume();
vCup.delete();
check('造件：杯子有体积', cupVol > 2000, cupVol.toFixed(0) + ' mm³');
check('造件：球头有体积', geoToManifold(ball.geometry).volume() > 300, '');

/* ---------- 接口 ---------- */
const info = analyzeContact(cup, ball);
check('接口：找到接触点', !!info && info.count > 20, info ? 'count=' + info.count : 'null');
const params = {
  type: 'dowel', style: 'prism', shape: 'circle', depth: 4, depthTol: 0.1,
  size: 2, sizeTol: 0.2, count: 1, clearance: 0.2,
  clearInterference: true, carveSide: 'A', carveMode: 'wall', wallDepth: null, wallFlip: false,
  cutMode: 'none', cutSize: 16, cutTiltU: 0, cutTiltV: 0, cutOffset: 0,
};
const n = cutNormal(info, params);
check('接口：法线是 ±Z', Math.abs(Math.abs(n.z) - 1) < 0.1, n.toArray().map(v => v.toFixed(2)).join(','));

/* ---------- 1) 贴形让位：互嵌 0，但装不进（复现用户现象） ---------- */
const overlap = geoToManifold(cup.geometry).intersect(geoToManifold(ball.geometry));
const ov = overlap.volume();
overlap.delete();
check('贴形：互嵌体积≈0（严丝合缝也装不进）', ov < 2, ov.toFixed(2) + ' mm³');

const shapeCheck = assemblyCheck(cup, ball, n);
check('贴形让位后：扣不进去', shapeCheck.ok === false, `blocked=${shapeCheck.blocked}`);
check('贴形让位后：说得出卡在哪儿', shapeCheck.reach > 0 && shapeCheck.reach < 12,
  'reach=' + shapeCheck.reach);

/* ---------- 2) 直壁让位 ---------- */
const sil = plugSilhouette(ball, info, n, 0.2);
check('轮廓：取到球头截面', !!sil && sil.poly.length >= 8, sil ? 'sides=' + sil.poly.length : 'null');
check('轮廓：半径≈球半径+间隙', !!sil && Math.abs(sil.rMax - 7.7) < 0.35, sil ? sil.rMax.toFixed(2) : '');

const cz = info.center.z;
const prismGeo = prismAlong([[0, 0], [2, 0], [2, 2], [0, 2]], info.center, info.u, info.v, n, cz, cz + 5);
const prismMan = geoToManifold(prismGeo);
const prismVol = prismMan.volume();
prismMan.delete();
check('柱体：体积=底面积×高（4×5=20）', Math.abs(prismVol - 20) < 0.05, prismVol.toFixed(3));
check('柱体：体积为正（法线朝外，没写反）', prismVol > 0, prismVol.toFixed(3));

function wall(side = 'A', depth = null, clearance = 0.2, flip = false) {
  const p = { ...params, carveSide: side, wallDepth: depth, clearance, wallFlip: flip };
  const hostMesh = side === 'A' ? cup : ball;
  const plugMesh = side === 'A' ? ball : cup;
  const host = geoToManifold(hostMesh.geometry);
  const before = host.volume();
  const r = carveStraightWall(host, plugMesh, info, p);
  const after = r.man.volume();
  const out = {
    removed: before - after, before, after, s0: r.s0, s1: r.s1, rMax: r.rMax, d: r.d,
    ok: null,
  };
  const hostGeo = new THREE.BufferGeometry();
  // 直接用 manifold 转回网格做可装性检查
  const m = r.man.getMesh();
  hostGeo.setAttribute('position', new THREE.Float32BufferAttribute(Array.from(m.vertProperties), 3));
  hostGeo.setIndex(Array.from(m.triVerts));
  out.check = assemblyCheck({ geometry: hostGeo }, plugMesh, r.d);
  hostGeo.dispose();
  r.man.delete(); r.removedMan.delete(); host.delete();
  return out;
}

const w1 = wall('A');
check('直壁：削掉了材料（唇边）', w1.removed > 20, w1.removed.toFixed(1) + ' mm³');
check('直壁：柱体半径 = 球头轮廓', Math.abs(w1.rMax - 7.7) < 0.35, w1.rMax.toFixed(2));
check('直壁之后：能直线扣进去', w1.check.ok === true, `blocked=${w1.check.blocked} reach=${w1.check.reach}`);
check('直壁：起点在接口稍往里', w1.s0 < cz && w1.s0 > cz - 3, w1.s0.toFixed(2) + ' vs ' + cz.toFixed(2));

/* 深度：太浅够不到唇边 → 还是卡；够深 → 通 */
const wShallow = wall('A', 3);
check('深度 3 mm：够不到唇口，仍卡住', wShallow.removed < w1.removed * 0.4 && wShallow.check.ok === false,
  `removed=${wShallow.removed.toFixed(2)} blocked=${wShallow.check.blocked}`);
const wDeep = wall('A', 8);
check('深度 8 mm：打通了', wDeep.removed > 20 && wDeep.check.ok === true,
  `removed=${wDeep.removed.toFixed(1)} blocked=${wDeep.check.blocked}`);
check('深度越大削得越多（但打穿后不再增加）', wDeep.removed <= w1.removed + 0.5,
  `${wDeep.removed.toFixed(1)} ≤ ${w1.removed.toFixed(1)}`);

/* 间隙：单调 */
const w0 = wall('A', null, 0);
const w3 = wall('A', null, 0.3);
check('间隙 0 → 0.3：削得更多', w3.removed > w0.removed + 0.5,
  `${w0.removed.toFixed(1)} → ${w3.removed.toFixed(1)}`);
check('间隙 0 → 0.3：柱体半径跟着变大', w3.rMax > w0.rMax + 0.2,
  `${w0.rMax.toFixed(2)} → ${w3.rMax.toFixed(2)}`);

/* 方向翻转：从另一头下刀 —— 削的是杯底，结果必须明显不同（说明方向真的反了） */
const wFlip = wall('A', null, 0.2, true);
check('翻转插入方向：切到了另一头（削杯底）', wFlip.removed > w1.removed + 20,
  `${wFlip.removed.toFixed(1)} vs ${w1.removed.toFixed(1)}`);
check('翻转插入方向：削掉的位置不在唇边那一圈', Math.abs(wFlip.s1 - w1.s1) > 3,
  `s1 ${wFlip.s1.toFixed(2)} vs ${w1.s1.toFixed(2)}`);

/* 削反了（削球，球是凸件）：会把球削没 —— 必须能被看出来是「削太多」 */
const wWrong = wall('B');
check('削反（削凸件）：削掉球的一大半', wWrong.removed > wWrong.before * 0.3,
  `${wWrong.removed.toFixed(0)} / ${wWrong.before.toFixed(0)}`);

/* ---------- 3) 一键切平 ---------- */
const size = autoCutSize(info);
check('一键切平：切面盖得住接口', size >= 16 && size <= 40, 'size=' + size);
check('一键切平：按接触范围算（≥ 直径+6）', size >= 2 * 7.5 + 6 - 1, 'size=' + size);

const cutParams = { ...params, cutMode: 'plane', cutSize: size, cutTiltU: 0, cutTiltV: 0, cutOffset: 0, clearInterference: false };

/* 切完之后是不是两个平面：用 previewCarve 拿切掉的体积，再手算 A/B 各剩多少 */
const pv = previewCarve(cup, ball, info, cutParams);
check('一键切平：预览切掉了两块（A、B 各一刀）', pv.items.length === 2, 'items=' + pv.items.length);
check('一键切平：切掉的都是实的', pv.volume > 1, pv.volume.toFixed(1) + ' mm³');
pv.items.forEach(it => it.geo && it.geo.dispose && it.geo.dispose());

/* 切平之后：两件对贴成两个平面，能不能直线对插？（这条路天生没有倒扣） */
const cutD = info.center.dot(n);
const gapC = 0.2;
const boxA = C.cube([40, 40, 40], true).translate([0, 0, cutD - gapC / 2 - 20]);   // z ≤ d-c/2
const boxB = C.cube([40, 40, 40], true).translate([0, 0, cutD + gapC / 2 + 20]);   // z ≥ d+c/2
const manA = geoToManifold(cup.geometry).intersect(boxA);
const manB = geoToManifold(ball.geometry).intersect(boxB);
boxA.delete(); boxB.delete();
const cutA = toMesh(manA, 'A-cut');
const cutB = toMesh(manB, 'B-cut');
cutA.geometry.computeBoundingBox();
cutB.geometry.computeBoundingBox();
check('切平：A 的切面落在同一平面上', Math.abs(cutA.geometry.boundingBox.max.z - (cutD - gapC / 2)) < 0.01,
  cutA.geometry.boundingBox.max.z.toFixed(3));
check('切平：B 的切面也落在同一平面上', Math.abs(cutB.geometry.boundingBox.min.z - (cutD + gapC / 2)) < 0.01,
  cutB.geometry.boundingBox.min.z.toFixed(3));
const cutCheck = assemblyCheck(cutA, cutB, n);
check('切平之后：能直线对插（没有倒扣）', cutCheck.ok === true,
  `blocked=${cutCheck.blocked} reach=${cutCheck.reach}`);

/* 平面对贴能不能打销钉：中心是空腔（球被切掉半个），得在环上打 —— 这不是本次要验的，
   但这块能证明 v2.9 的「切面上找工作位」在切平后照样能给出方案 */
const pegFound = (await import('./src/geom.js')).placePegsOnCutPlane(
  bvhOf(cutA), bvhOf(cutB), info, n, cutD, { ...params, cutMode: 'plane' });
check('切平之后：切面上能找到销钉位（找得到就垂直于切面，找不到也不报错）',
  !pegFound || Math.abs(Math.abs(pegFound.axis.dot(n)) - 1) < 1e-6,
  pegFound ? 'ok' : 'null（这对零件是球面切到相切，本来就没有能跨两件的肉）');

/* ---------- v2.11：检查要分得清「互插」和「真的扣不进」 ----------
   互插 = 插件有点本来就埋在 host 里（贴形会削掉），不该算倒扣；
   判据：沿抽出方向的射线穿过 host 奇数次 = 起点在里面。 */
{
  const A = toMesh(C.cube([20, 20, 20], true), 'boxA');          // -10..10
  const B = toMesh(C.cube([8, 8, 8], true).translate([10, 0, 0]), 'boxB');   // 6..14，压进 A 4 mm
  const r = assemblyCheck(A, B, new THREE.Vector3(1, 0, 0));
  check('互插不算挡路：压进去的立方体能通过', r.ok === true, `blocked=${r.blocked} inside=${r.inside}`);
  check('互插被单独数出来（inside > 0）', r.inside > 0, `inside=${r.inside}/${r.checked}`);
  A.geometry.dispose(); B.geometry.dispose();
}

/* ---------- v2.11：按需打通（先贴形 → 再查 → 真挡才拉柱体） ---------- */
{
  const host = geoToManifold(cup.geometry);
  const plugMan = geoToManifold(ball.geometry);
  const vBefore = host.volume();
  const w = carveByNeed(host, plugMan, ball, info, { ...params, carveMode: 'wall' });
  check('按需打通：球比口大 → 走到拉柱体', w.stage === 'wall', `stage=${w.stage}`);
  check('按需打通：拉完能直线扣进去', !!(w.assemble && w.assemble.ok), `blocked=${w.assemble && w.assemble.blocked}`);
  check('按需打通：削量 = 互插 + 通道，不会把整件削光', w.removed > 50 && w.removed < vBefore * 0.5,
    `${w.removed.toFixed(1)} mm³ / ${(w.removedPct)}%`);
  w.man.delete(); w.pieces.forEach(m => { try { m.delete(); } catch (e) {} });
  host.delete(); plugMan.delete();
}
{
  /* 球比口小（r4.6 < 唇口 r5.5）：本来就扣得进 → 只贴形，不拉柱体 */
  const small = toMesh(C.sphere(4.6, 64).scale([1, 1, 0.45]).translate([0, 0, 6.4]), 'small');
  const host = geoToManifold(cup.geometry);
  const plugMan = geoToManifold(small.geometry);
  const w = carveByNeed(host, plugMan, small, info, { ...params, carveMode: 'wall' });
  check('按需打通：本来就扣得进 → 停在贴形，不拉柱体', w.stage === 'shape' && w.skipped === true,
    `stage=${w.stage} 削 ${w.removed.toFixed(1)} mm³`);
  check('按需打通：只削了很小一层（< 1/4 件体积）', w.removedPct < 25, `${w.removedPct}%`);
  w.man.delete(); w.pieces.forEach(m => { try { m.delete(); } catch (e) {} });
  host.delete(); plugMan.delete(); small.geometry.dispose();
}

console.log(`\n通过 ${pass} / 失败 ${fail}`);
if (fail) { console.log('失败项：'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }


