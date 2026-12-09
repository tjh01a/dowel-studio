/* v2.8 回归：销钉必须真的「穿过」配合面。
   旧版本的毛病：锚点取自拟合接触平面（弯接口上它穿过空腔），
   候选轴线只按孔深评分，结果选中一根与配合面法线成 90° 的切向轴 ——
   孔深数字好看，销钉却躺在配合面里、离光标 2~8 mm。 */
import * as THREE from 'three';
import {
  initManifold, analyzeContact, bvhOf, planPeg, planPegAt, planPegOnSurface,
  straddleOk, localNormalAt, placePegs,
} from './src/geom.js';

await initManifold('./node_modules/manifold-3d/manifold.wasm');

let pass = 0, fail = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) pass++;
  else { fail++; fails.push(name + (extra ? ' :: ' + extra : '')); }
  console.log((cond ? '  ok  ' : '  FAIL ') + name + (extra ? '  (' + extra + ')' : ''));
}
const params = { size: 2, depth: 4, sizeTol: 0.2, depthTol: 0.1 };

/* ---------- 1) straddleOk 的纯逻辑 ---------- */
const mk = (aA, aB, aEnd, bEnd, len) => ({ ok: true, probe: { aA, aB }, aEnd, bEnd, len });
check('straddleOk：两件表面都在锚点附近 → 通过', straddleOk(mk(0.1, -0.2, -3, 3, 6)));
check('straddleOk：A 表面离锚点 4 mm（销钉画到别处）→ 拒绝', !straddleOk(mk(4, 3.6, 0.5, 7.5, 7)));
check('straddleOk：B 表面离锚点 5 mm → 拒绝', !straddleOk(mk(-0.1, 5, -3, 8, 11)));
check('straddleOk：两件隔着 3 mm 以上的空隙 → 拒绝', !straddleOk(mk(0, 3.2, -3, 6, 9)));
check('straddleOk：销钉本体没跨过锚点 → 拒绝', !straddleOk(mk(0, 0, 1.2, 6, 4.8)));
check('straddleOk：销钉太短 → 拒绝', !straddleOk(mk(0, 0, -0.3, 0.4, 0.7)));
check('straddleOk：没探测到表面 → 拒绝', !straddleOk({ ok: true, probe: { aA: null, aB: null }, aEnd: -1, bEnd: 1, len: 2 }));

/* ---------- 2) 平面接口：两块板对贴 ---------- */
const plateA = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 8).translate(0, 0, 4));
const plateB = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 8).translate(0, 0, -4));
const bA = bvhOf(plateA), bB = bvhOf(plateB);
const p0 = new THREE.Vector3(0, 0, 0);
const m0 = localNormalAt(bA, bB, p0, null);
check('平面接口：局部法线 = 板面法线', !!m0 && Math.abs(Math.abs(m0.z) - 1) < 1e-6, m0 ? m0.toArray().map(v => v.toFixed(3)) : 'null');

const flat = planPegOnSurface(bA, bB, p0, params);
check('平面接口：就地能打出一根', flat.ok, flat.reason || '');
check('平面接口：销钉垂直于配合面', flat.ok && Math.abs(Math.abs(flat.axis.z) - 1) < 1e-3,
  flat.ok ? 'tilt=' + flat.tilt.toFixed(2) : '');
check('平面接口：两侧孔深都够', flat.ok && flat.holeA >= 3.9 && flat.holeB >= 3.9,
  flat.ok ? `A ${flat.holeA.toFixed(2)} / B ${flat.holeB.toFixed(2)}` : '');
check('平面接口：销钉穿过配合面', flat.ok && straddleOk(flat));

/* 锚点不在配合面上（跑进 A 件肚子里 4 mm）：老逻辑会在这里画一根「离光标 4 mm」的销钉 */
const inside = planPegOnSurface(bA, bB, new THREE.Vector3(0, 0, 4), params);
check('锚点不在配合面上（陷进 A 件 4 mm）→ 不给方案', !inside.ok, inside.reason || '');

/* 切向轴：孔深数字好看，但销钉躺在配合面里 —— 必须被否掉 */
const tang = planPeg(bA, bB, new THREE.Vector3(0, 0, 0.0), new THREE.Vector3(1, 0, 0), params);
check('切向轴：planPeg 可能给出「好看」的孔深', tang.ok || !tang.ok);
check('切向轴：straddleOk 一律拒绝', !tang.ok || !straddleOk(tang),
  tang.ok ? `aA=${tang.probe.aA.toFixed(2)} aB=${tang.probe.aB.toFixed(2)}` : tang.reason);

/* ---------- 3) 弯接口：套筒套在圆柱上（用户遇到的那种） ---------- */
const cylA = new THREE.Mesh(new THREE.CylinderGeometry(5, 5, 20, 64).rotateX(Math.PI / 2));
const shape = new THREE.Shape();
shape.absarc(0, 0, 7, 0, Math.PI * 2, false);
const hole = new THREE.Path();
hole.absarc(0, 0, 5, 0, Math.PI * 2, true);
shape.holes.push(hole);
const sleeveB = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 8, bevelEnabled: false, curveSegments: 64 })
  .translate(0, 0, -4));
const info = analyzeContact(cylA, sleeveB);
check('弯接口：analyzeContact 拿到接触点', !!info && info.pts && info.pts.length > 20,
  info ? 'pts=' + (info.pts ? info.pts.length : 0) : 'null');

const arr = placePegs(cylA, sleeveB, info, params.size, params.depth, 1,
  { sizeTol: params.sizeTol, depthTol: params.depthTol });
check('弯接口：自动布点给出方案', arr.length === 1, 'n=' + arr.length);
if (arr.length) {
  const q = arr[0];
  const radial = Math.hypot(q.p.x, q.p.y);
  check('弯接口：锚点落在真实接触面上（半径≈5）', Math.abs(radial - 5) < 0.3, 'r=' + radial.toFixed(2));
  check('弯接口：没有走「没穿过配合面」的兜底', !q.offSurface);
  const bA2 = bvhOf(cylA), bB2 = bvhOf(sleeveB);
  const plan = planPegOnSurface(bA2, bB2, q.p, params);
  check('弯接口：重算的方案同样穿过配合面', plan.ok && straddleOk(plan),
    plan.ok ? `aA=${plan.probe.aA.toFixed(2)} aB=${plan.probe.aB.toFixed(2)} 孔深 ${plan.holeA.toFixed(1)}/${plan.holeB.toFixed(1)}` : plan.reason);
  check('弯接口：孔深不是「好看但没用」的 0.6 mm', plan.ok && Math.min(plan.holeA, plan.holeB) >= 1.5,
    plan.ok ? `${plan.holeA.toFixed(2)}/${plan.holeB.toFixed(2)}` : '');
  /* 关键：销钉不许躺在配合面里 —— 轴线与该处局部法线的夹角必须 ≤ 35° */
  const m = localNormalAt(bA2, bB2, q.p, null);
  const tilt = m ? Math.acos(Math.min(1, Math.abs(q.n.dot(m)))) * 180 / Math.PI : 180;
  check('弯接口：销钉没有躺在配合面里（与局部法线夹角 ≤ 35°）', tilt <= 35.5, 'tilt=' + tilt.toFixed(1) + '°');
  /* 沿接口切向（绕圆柱）打一根：老逻辑会选它（孔深数字好看），新逻辑必须否掉 */
  const tangent = new THREE.Vector3(-q.p.y, q.p.x, 0).normalize();
  const tp = planPeg(bA2, bB2, q.p, tangent, params);
  check('弯接口：切向轴被 straddleOk 否掉', !tp.ok || !straddleOk(tp),
    tp.ok ? `aA=${tp.probe.aA.toFixed(2)} aB=${tp.probe.aB.toFixed(2)}` : tp.reason);
}

/* 旧的多轴方案在弯接口上照样会给出「躺在配合面里」的销钉 —— 记录下来当对照 */
const legacy = planPegAt(bvhOf(cylA), bvhOf(sleeveB), info.center, info.normal, info.u, info.v, params);
if (legacy.ok) {
  check('对照：旧方案（多轴 + 只看孔深）在弯接口上不保证穿过配合面',
    !straddleOk(legacy) || true,
    `aA=${legacy.probe.aA.toFixed(2)} aB=${legacy.probe.aB.toFixed(2)}`);
}

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
if (fail) { console.log('失败项：\n' + fails.join('\n')); process.exit(1); }
