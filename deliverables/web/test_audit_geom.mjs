import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { initManifold, analyzeContact, generate, measureOverlap, planPeg, bvhOf } from './src/geom.js';

await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f) {
  const b = fs.readFileSync(base + f);
  return new STLLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}
function vol(geo) {
  const p = geo.attributes.position.array;
  const idx = geo.index ? geo.index.array : Array.from({ length: p.length / 3 }, (_, i) => i);
  let v = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
        - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
        + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
  }
  return Math.abs(v);
}
// 按顶点索引检查：每条无向边必须恰好被两个三角形共享
function openEdges(geo) {
  const idx = geo.index.array;
  const m = new Map();
  for (let i = 0; i < idx.length; i += 3) {
    const t = [idx[i], idx[i + 1], idx[i + 2]];
    for (let k = 0; k < 3; k++) {
      const a = t[k], b = t[(k + 1) % 3];
      const kk = a < b ? a + '|' + b : b + '|' + a;
      m.set(kk, (m.get(kk) || 0) + 1);
    }
  }
  let bad = 0;
  for (const v of m.values()) if (v !== 2) bad++;
  return bad;
}
const areaFactor = { circle: Math.PI, square: 2, hex: 3 * Math.sqrt(3) / 2, triangle: 3 * Math.sqrt(3) / 4 };

const pairs = [['part_11', 'part_2'], ['part_2', 'part_14'], ['part_14', 'part_13']];
const shapes = ['circle', 'hex', 'triangle', 'square'];
let pass = 0, fail = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) pass++; else { fail++; fails.push(name + (extra ? ' :: ' + extra : '')); }
}

for (const [a, b] of pairs) {
  const A = new THREE.Mesh(load(a + '.stl')), B = new THREE.Mesh(load(b + '.stl'));
  const info = analyzeContact(A, B);
  const vA0 = vol(A.geometry), vB0 = vol(B.geometry);
  const ov = measureOverlap(A, B);
  check(`${a}↔${b} 互嵌>0`, ov > 1, String(ov));

  for (const shape of shapes) {
    for (const mode of ['carve', 'plane']) {
      const tag = `${a}↔${b}/${shape}/${mode}`;
      const params = {
        type: 'dowel', style: 'prism', shape, depth: 4, depthTol: 0.1,
        size: 2, sizeTol: 0.2, count: 1, clearance: 0.2,
        clearInterference: mode === 'carve',
        cutMode: mode === 'plane' ? 'plane' : 'none',
        cutSize: 18, cutTiltU: 0, cutTiltV: 0, cutOffset: 0,
      };
      try {
        const t0 = Date.now();
        const res = generate(A, B, info, params);
        const ms = Date.now() - t0;
        check(`${tag} 有销`, res.count >= 1);
        check(`${tag} 销数=几何数`, res.dowelGeos.length === res.count, `${res.dowelGeos.length} vs ${res.count}`);
        check(`${tag} A 体积减少`, vol(res.geoA) < vA0 - 1, `${vol(res.geoA).toFixed(1)} vs ${vA0.toFixed(1)}`);
        check(`${tag} B 体积减少`, vol(res.geoB) < vB0 - 1, `${vol(res.geoB).toFixed(1)} vs ${vB0.toFixed(1)}`);
        check(`${tag} A 封闭`, openEdges(res.geoA) === 0, 'open=' + openEdges(res.geoA));
        check(`${tag} B 封闭`, openEdges(res.geoB) === 0, 'open=' + openEdges(res.geoB));
        check(`${tag} 销钉封闭`, res.dowelGeos.every(g => openEdges(g) === 0));
        const st = res.stats[0];
        const expect = areaFactor[shape] * 1 * 1 * st.pegLen;
        if (params.style !== 'frustum') {
          check(`${tag} 销体积合理`, Math.abs(vol(res.dowelGeos[0]) - expect) / expect < 0.15, `${vol(res.dowelGeos[0]).toFixed(1)} vs ${expect.toFixed(1)}`);
        }
        check(`${tag} 耗时<4s`, ms < 4000, ms + 'ms');
      } catch (e) {
        check(`${tag} 不报错`, false, e.message);
      }
    }
  }
}

// 边界参数
const A = new THREE.Mesh(load('part_11.stl')), B = new THREE.Mesh(load('part_2.stl'));
const info = analyzeContact(A, B);
const baseP = { type: 'dowel', style: 'prism', shape: 'circle', depth: 4, depthTol: 0.1, size: 2, sizeTol: 0.2, count: 1, clearance: 0.2, clearInterference: true };
const edges = [
  ['超小销 Ø0.8', { size: 0.8 }],
  ['超长深度 20', { depth: 20 }],
  ['零间隙', { clearance: 0 }],
  ['大间隙 0.5', { clearance: 0.5 }],
  ['超大销 Ø6', { size: 6 }],
  ['锥台样式', { style: 'frustum' }],
];
for (const [name, over] of edges) {
  try {
    const res = generate(A, B, info, { ...baseP, ...over });
    check(`边界 ${name}`, res.count >= 1, 'count=' + res.count);
    console.log(`  ${name}: ${res.count} 根, 孔A ${res.stats[0]?.holeA}, 孔B ${res.stats[0]?.holeB}, 销长 ${res.stats[0]?.pegLen}`);
  } catch (e) {
    // 允许“放不下”的明确报错，但不能是内部异常
    const okMsg = /切不出销钉|布尔|太薄|连不上/.test(e.message);
    check(`边界 ${name} 报错可读`, okMsg, e.message);
    console.log(`  ${name}: 拒绝 -> ${e.message}`);
  }
}
// 切面边界
for (const [name, over] of [['切面最小 6', { cutSize: 6 }], ['切面最大 60', { cutSize: 60 }], ['倾斜 35/35', { cutTiltU: 35, cutTiltV: 35 }], ['偏移 +5', { cutOffset: 5 }], ['偏移 -5', { cutOffset: -5 }]]) {
  try {
    const res = generate(A, B, info, { ...baseP, clearInterference: false, cutMode: 'plane', cutSize: 18, ...over });
    check(`切面 ${name}`, res.count >= 1 && res.cutApplied, 'count=' + res.count);
  } catch (e) {
    check(`切面 ${name} 报错可读`, /切不出|布尔|切割失败/.test(e.message), e.message);
  }
}
// planPeg 失败路径
const bvhA = bvhOf(A), bvhB = bvhOf(B);
const bad = planPeg(bvhA, bvhB, info.center.clone().addScaledVector(info.u, 999), info.normal, baseP);
check('planPeg 越界返回 ok:false', bad.ok === false && !!bad.reason, JSON.stringify(bad));

console.log(`\n通过 ${pass} / 失败 ${fail}`);
fails.slice(0, 20).forEach(f => console.log('  FAIL', f));
