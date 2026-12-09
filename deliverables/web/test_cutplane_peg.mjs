/* v2.9 回归：平面切割模式下，销钉必须垂直于切面、锚点落在切面上。
   以前的毛病：切面切平了，销钉还是照「切之前量到的斜边法线」打下去 ——
   用户看到「切面整齐了，销钉还是歪的」。 */
import * as THREE from 'three';
import {
  initManifold, analyzeContact, bvhOf, cutNormal, planPegOnCutPlane,
  placePegsOnCutPlane, generate,
} from './src/geom.js';
import fs from 'node:fs';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';

await initManifold('./node_modules/manifold-3d/manifold.wasm');

let pass = 0, fail = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) pass++;
  else { fail++; fails.push(name + (extra ? ' :: ' + extra : '')); }
  console.log((cond ? '  ok  ' : '  FAIL ') + name + (extra ? '  (' + extra + ')' : ''));
}

const params = {
  type: 'dowel', style: 'prism', shape: 'circle', depth: 4, depthTol: 0.1,
  size: 2, sizeTol: 0.2, count: 1, clearance: 0.2,
  clearInterference: false, cutMode: 'plane',
  cutSize: 18, cutTiltU: 0, cutTiltV: 0, cutOffset: 0,
};

/* ---------- 1) 两块板对贴：切面正好在配合面上 ---------- */
const plateA = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 8).translate(0, 0, 4));   // z ∈ [0,8]
const plateB = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 8).translate(0, 0, -4));  // z ∈ [-8,0]
const info = analyzeContact(plateA, plateB);
const n = cutNormal(info, params);
const p0 = new THREE.Vector3(0, 0, 0);
const bA = bvhOf(plateA), bB = bvhOf(plateB);

const cut0 = planPegOnCutPlane(bA, bB, p0, n, params);
check('平板切面：中心能打', cut0.ok, cut0.reason || '');
check('平板切面：轴线就是切面法线', cut0.ok && Math.abs(Math.abs(cut0.axis.z) - 1) < 1e-6,
  cut0.ok ? cut0.axis.toArray().map(v => v.toFixed(3)).join(',') : '');
check('平板切面：两侧孔深都够', cut0.ok && cut0.holeA >= 3.9 && cut0.holeB >= 3.9,
  cut0.ok ? `A ${cut0.holeA.toFixed(2)} / B ${cut0.holeB.toFixed(2)}` : '');
check('平板切面：销钉以切面为 0 跨过去', cut0.ok && Math.abs(cut0.aEnd + 3.9) < 0.3 && Math.abs(cut0.bEnd - 3.9) < 0.3,
  cut0.ok ? `aEnd ${cut0.aEnd.toFixed(2)} bEnd ${cut0.bEnd.toFixed(2)}` : '');

/* 切面跑到两件外面 3 mm（切的是空气）：必须拒绝，并说清差多少 */
const air = planPegOnCutPlane(bA, bB, new THREE.Vector3(0, 0, 3), n, params);
check('切面没切进材料 → 拒绝', !air.ok, air.reason || '');
check('切面没切进材料 → 说清差几毫米', !air.ok && /还差|没有材料/.test(air.reason || ''), air.reason || '');

/* ---------- 2) 切面中心是空腔（未拆件的球窝/套筒）：要自动挪到能打的边上 ---------- */
function ring(z0, thick) {
  const s = new THREE.Shape();
  s.absarc(0, 0, 8.5, 0, Math.PI * 2, false);
  const hole = new THREE.Path();
  hole.absarc(0, 0, 5, 0, Math.PI * 2, true);
  s.holes.push(hole);
  return new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: false, curveSegments: 64 })
    .translate(0, 0, z0));
}
const ringA = ring(-4, 4);   // z ∈ [-4,0]
const ringB = ring(0, 4);    // z ∈ [0,4]
const info2 = analyzeContact(ringA, ringB);
const n2 = cutNormal(info2, params);
const bA2 = bvhOf(ringA), bB2 = bvhOf(ringB);
const centre = planPegOnCutPlane(bA2, bB2, info2.center.clone(), n2, params);
check('空腔中心：直接打不了（这里就是那个洞）', !centre.ok, centre.reason || '');

const found = placePegsOnCutPlane(bA2, bB2, info2, n2, info2.center.dot(n2) + 0.0, params);
check('空腔中心：自动挪到切面上能打的位置', !!found && found.ok, found ? '' : 'null');
if (found) {
  const off = Math.abs(found.p.dot(n2) - info2.center.dot(n2));
  check('空腔中心：锚点落在切面上', off < 0.6, 'off=' + off.toFixed(3));
  check('空腔中心：销钉仍然垂直于切面', Math.abs(Math.abs(found.axis.dot(n2)) - 1) < 1e-6,
    found.axis.toArray().map(v => v.toFixed(3)).join(','));
  const radial = Math.hypot(found.p.x, found.p.y);
  check('空腔中心：锚点落在环上（半径 5~8.5）', radial > 5 && radial < 8.5, 'r=' + radial.toFixed(2));
  /* 环只有 4 mm 厚：孔深必然被料厚卡住（4 - 0.7 壁厚余量 = 3.3），不是 bug */
  check('空腔中心：两侧孔深被料厚卡住但也够用', found.holeA >= 3.0 && found.holeB >= 3.0,
    `A ${found.holeA.toFixed(2)} / B ${found.holeB.toFixed(2)}`);
}

/* 切面太小、够不着能打的位置：要给「切面至少要多大」的提示 */
const tiny = Object.assign({}, params, { cutSize: 6 });
const hint = {};
const none = placePegsOnCutPlane(bA2, bB2, info2, n2, info2.center.dot(n2), tiny, hint);
check('切面太小时打不进去 → 返回 null', none === null);
check('切面太小时 → 给出建议尺寸', hint.needSize > 6, 'needSize=' + hint.needSize);
const bigger = Object.assign({}, params, { cutSize: hint.needSize || 18 });
const okBig = placePegsOnCutPlane(bA2, bB2, info2, n2, info2.center.dot(n2), bigger);
check('把切面调到建议尺寸就能打', !!okBig, okBig ? '' : 'null');

/* ---------- 3) 真实模型：切开之后生成 ---------- */
function load(f) {
  const b = fs.readFileSync('testdata/' + f);
  const g = new STLLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  return new THREE.Mesh(g);
}
const A = load('part_11.stl'), B = load('part_2.stl');
const info3 = analyzeContact(A, B);
const n3 = cutNormal(info3, params);
const realPlan = placePegsOnCutPlane(bvhOf(A), bvhOf(B), info3, n3, info3.center.dot(n3), params);
check('真实关节：切面上找得到位置', !!realPlan, realPlan ? '' : 'null');
check('真实关节：轴线 = 切面法线', !!realPlan && Math.abs(Math.abs(realPlan.axis.dot(n3)) - 1) < 1e-6);
check('真实关节：锚点落在切面上', !!realPlan &&
  Math.abs(realPlan.p.dot(n3) - info3.center.dot(n3)) < 0.6,
  realPlan ? 'off=' + Math.abs(realPlan.p.dot(n3) - info3.center.dot(n3)).toFixed(3) : '');

const res = generate(A, B, info3, params);
check('真实关节：生成成功', res.count >= 1, 'count=' + res.count);
check('真实关节：确实切了平面', res.cutApplied === true);
check('真实关节：销钉穿过切面（两侧都咬住）', res.count >= 1 &&
  Math.abs(res.stats[0].aA) < 0.05 && Math.abs(res.stats[0].aB - params.clearance) < 0.05,
  res.count ? `aA ${res.stats[0].aA} aB ${res.stats[0].aB}` : '');
check('真实关节：两侧孔深都够', res.count >= 1 && res.stats[0].holeA >= 3.9 && res.stats[0].holeB >= 3.9,
  res.count ? `A ${res.stats[0].holeA} / B ${res.stats[0].holeB}` : '');

console.log(`\n通过 ${pass} / 失败 ${fail}`);
if (fail) { fails.forEach(f => console.log('  FAIL ' + f)); process.exit(1); }
