/* v2.5 回归：切面形状（圆 / 正方形 / 六边形）必须真的切出对应形状
   背景：v2.4 只做了「方片」且只有 cube 分支；v2.5 面板把形状提升成主功能（圆/正方/六边），
   如果几何层把 hex 吞成 disc，用户看到的六边形只是画面上的假象，切下去还是圆柱。
   三重核对：① 切掉的体积换算出截面面积，与理论面积比；② 三种形状都能把圆柱切成两件；
   ③ 切面交线被按形状裁剪，绝不越界。
   运行：node test_shape_cut.mjs */
import * as THREE from 'three';
import { initManifold, splitLocal, cutOutline } from './src/geom.js';

await initManifold('./node_modules/manifold-3d/manifold.wasm');

let pass = 0, fail = 0;
const fails = [];
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name + (extra ? '  (' + extra + ')' : '')); }
  else { fail++; fails.push(name + (extra ? ' :: ' + extra : '')); console.log('  FAIL ' + name + (extra ? '  :: ' + extra : '')); }
};
const f = (v, n = 1) => +v.toFixed(n);
const R = 25, KERF = 0.4;

/* ---------------------------------------------------------------- 1) 截面积 */
console.log('\n== 1) 平板 120×120×20，中间下一刀：截面积应等于形状面积 ==');
const plate = new THREE.Mesh(new THREE.BoxGeometry(120, 120, 20).toNonIndexed(), new THREE.MeshStandardMaterial());
const expectArea = {
  disc: Math.PI * R * R,
  square: 4 * R * R,
  hex: 3 * Math.sqrt(3) / 2 * R * R,
};
const areaOf = {};
for (const shape of ['disc', 'square', 'hex']) {
  const r = splitLocal(plate, { point: new THREE.Vector3(0, 0, 0), normal: new THREE.Vector3(0, 0, 1), radius: R, kerf: KERF, shape });
  areaOf[shape] = r.kerfVolume / KERF;
  console.log(`     ${shape}: 截面 ${f(areaOf[shape])} mm²（理论 ${f(expectArea[shape])}）`);
  check(`${shape} 截面积对得上`, Math.abs(areaOf[shape] - expectArea[shape]) / expectArea[shape] < 0.03,
    `${f(areaOf[shape])} vs ${f(expectArea[shape])}`);
}
check('正方形 > 圆（不是被当成圆）', areaOf.square > areaOf.disc * 1.2, `${f(areaOf.square)} / ${f(areaOf.disc)}`);
check('六边形 < 圆（不是被当成圆）', areaOf.hex < areaOf.disc * 0.92, `${f(areaOf.hex)} / ${f(areaOf.disc)}`);

/* ---------------------------------------------------------------- 2) 真切断 */
console.log('\n== 2) 圆柱 r=18 h=40：三种形状都能切成两件 ==');
const cyl = new THREE.Mesh(new THREE.CylinderGeometry(18, 18, 40, 96).toNonIndexed(), new THREE.MeshStandardMaterial());
for (const shape of ['disc', 'square', 'hex']) {
  let r = null;
  try { r = splitLocal(cyl, { point: new THREE.Vector3(0, 0, 0), normal: new THREE.Vector3(0, 1, 0), radius: 26, kerf: 0.3, shape }); }
  catch (e) { r = { error: e.message }; }
  check(`${shape} 切成两件`, !!r.separated, r.error || JSON.stringify(r.stats));
  if (r.separated) check(`${shape} 切面是真的（没有假切开）`, !r.fake, String(r.fake));
}

/* ---------------------------------------------------------------- 3) 交线裁剪 */
console.log('\n== 3) 截面 30×80 的窄条（超出切刀）：交线必须被按形状裁掉越界部分 ==');
const bar = new THREE.Mesh(new THREE.BoxGeometry(30, 80, 20).toNonIndexed(), new THREE.MeshStandardMaterial());
const stat = {};
for (const shape of ['disc', 'square', 'hex']) {
  const segs = cutOutline(bar, { point: new THREE.Vector3(0, 0, 0), normal: new THREE.Vector3(0, 0, 1), radius: R, kerf: KERF, shape });
  const ap = R * Math.cos(Math.PI / 6);
  let worst = 0, maxAbsY = 0, maxR = 0;
  for (let i = 0; i < segs.length; i += 3) {
    const x = segs[i], y = segs[i + 1];
    maxAbsY = Math.max(maxAbsY, Math.abs(y));
    maxR = Math.max(maxR, Math.hypot(x, y));
    if (shape === 'hex') {
      for (let k = 0; k < 6; k++) {
        const th = Math.PI / 6 + k * Math.PI / 3;
        worst = Math.max(worst, x * Math.cos(th) + y * Math.sin(th) - ap);
      }
    } else if (shape === 'square') {
      worst = Math.max(worst, Math.abs(x) - R, Math.abs(y) - R);
    } else {
      worst = Math.max(worst, Math.hypot(x, y) - R);
    }
  }
  stat[shape] = { n: segs.length / 6, worst, maxAbsY, maxR };
  console.log(`     ${shape}: ${stat[shape].n} 段 · 最远 ${f(maxAbsY)} mm · 越界 ${f(worst, 3)} mm`);
  check(`${shape} 有交线`, stat[shape].n >= 2, String(stat[shape].n));
  check(`${shape} 交线全在形状内`, worst <= 0.02, `越界 ${f(worst, 3)} mm`);
}
check('六边形把长边裁掉了（|y| 最远 ≈ 17 mm，圆/方都是 25）',
  stat.hex.maxAbsY < stat.square.maxAbsY * 0.8, `${f(stat.hex.maxAbsY)} vs ${f(stat.square.maxAbsY)}`);
check('六边形轮廓不出外接圆', stat.hex.maxR <= R + 0.02, f(stat.hex.maxR));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail) { console.log('失败项：\n - ' + fails.join('\n - ')); process.exit(1); }
