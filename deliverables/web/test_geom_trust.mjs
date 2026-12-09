/* v2.12 几何可信度回归（《项目全面优化计划书》阶段 1）
   验四件事：
   ① assemblyCheck 三态齐全（pass / blocked / unknown），unknown 带原因，绝不冒充通过；
   ② 抽样改成「按表面积分层」：同一个形状换三角密度，结论必须一致；
   ③ unknown 时 carveByNeed 不许动刀（只削互插那层），更不许拉柱体；
   ④ 薄壁、互插、相切这些边界样本要能分出类别。 */
import * as THREE from 'three';
import {
  initManifold, analyzeContact, assemblyCheck, carveByNeed, geoToManifold, bvhOf,
} from './src/geom.js';

const wasm = await initManifold('./node_modules/manifold-3d/manifold.wasm');
const C = wasm.Manifold;

let pass = 0, fail = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ok  ' + name + (extra ? '  (' + extra + ')' : '')); }
  else { fail++; fails.push(name + (extra ? ' :: ' + extra : '')); console.log('  FAIL ' + name + (extra ? '  (' + extra + ')' : '')); }
}
function toMesh(man, name = 'm') {
  const m = man.getMesh();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(Array.from(m.vertProperties), 3));
  g.setIndex(Array.from(m.triVerts));
  g.computeVertexNormals();
  man.delete();
  const mesh = new THREE.Mesh(g);
  mesh.name = name;
  return mesh;
}

console.log('\n== A 三态 ==');
{
  const host = toMesh(C.cube([20, 20, 20], true), 'host');
  const empty = new THREE.Mesh(new THREE.BufferGeometry());
  const r1 = assemblyCheck(host, empty, new THREE.Vector3(1, 0, 0));
  check('空插头件 → unknown', r1.status === 'unknown', r1.reason);
  check('unknown 的 ok 是 null（不是 true）', r1.ok === null, String(r1.ok));
  check('unknown 带原因文字', typeof r1.reason === 'string' && r1.reason.length > 0, r1.reason);

  const r2 = assemblyCheck(host, empty, new THREE.Vector3(0, 0, 0));
  check('零向量方向 → unknown', r2.status === 'unknown', r2.reason);

  const far = toMesh(C.cube([4, 4, 4], true).translate([20, 0, 0]), 'far');
  const r3 = assemblyCheck(host, far, new THREE.Vector3(1, 0, 0));
  check('完全分开的两件 → pass', r3.status === 'pass', `checked=${r3.checked} blocked=${r3.blocked}`);

  const near = toMesh(C.cube([4, 4, 4], true).translate([8.5, 0, 0]), 'near');   // 6.5..10.5，压进 3.5
  const r4 = assemblyCheck(host, near, new THREE.Vector3(1, 0, 0));
  check('压进实体 → pass + inside > 0（互插不算挡路）', r4.status === 'pass' && r4.inside > 0,
    `inside=${r4.inside}/${r4.checked}`);
  host.geometry.dispose(); far.geometry.dispose(); near.geometry.dispose(); empty.geometry.dispose();
}

console.log('\n== B 倒扣要判成 blocked ==');
{
  /* 方盒（内腔 10，口部留 6）里放一个 9.6 的方块：口小肚子大 = 倒扣 */
  const shellA = C.cube([16, 16, 16], true);
  const cav = C.cube([10, 10, 10], true);
  const hole = C.cube([6, 6, 10], true).translate([0, 0, 5]);      // 顶面开口只有 6 宽
  const s1 = shellA.subtract(cav); shellA.delete(); cav.delete();
  const hostMan = s1.subtract(hole); s1.delete(); hole.delete();
  const host = toMesh(hostMan, 'socket');
  const plug = toMesh(C.cube([9.6, 4.6, 4.6], true), 'plug');
  const r = assemblyCheck(host, plug, new THREE.Vector3(0, 0, 1));
  check('口小肚子大 → blocked', r.status === 'blocked', `blocked=${r.blocked}/${r.checked}`);
  check('blocked 时 reach 有具体数值', r.reach > 0 && r.reach < 20, `reach=${r.reach}`);
  host.geometry.dispose(); plug.geometry.dispose();
}

console.log('\n== C 抽样与三角密度无关 ==');
{
  /* 同一对形状，粗球 / 细球各造一次，结论必须一致 */
  function cup(seg) {
    let man = C.cylinder(12, 10, 10, seg, false);
    const cav = C.cylinder(9, 7.5, 7.5, seg, false).translate([0, 0, 3]);
    const t = man.subtract(cav); cav.delete(); man.delete();
    const lipOut = C.cylinder(2.5, 7.5, 7.5, seg, false).translate([0, 0, 9.5]);
    const lipIn = C.cylinder(2.7, 5.5, 5.5, seg, false).translate([0, 0, 9.4]);
    const lip = lipOut.subtract(lipIn); lipOut.delete(); lipIn.delete();
    const u = t.add(lip); lip.delete(); t.delete();
    return toMesh(u, 'cup' + seg);
  }
  function ball(seg, r = 7.5) { return toMesh(C.sphere(r, seg).scale([1, 1, 0.45]).translate([0, 0, 6.4]), 'ball' + seg); }

  const cases = [[24, 'coarse'], [96, 'fine']];
  const out = [];
  for (const [seg, tag] of cases) {
    const c = cup(seg), b = ball(seg);
    const r = assemblyCheck(c, b, new THREE.Vector3(0, 0, 1));
    out.push({ tag, status: r.status, checked: r.checked, blocked: r.blocked });
    console.log(`     ${tag}: status=${r.status} checked=${r.checked} blocked=${r.blocked}`);
    c.geometry.dispose(); b.geometry.dispose();
  }
  check('粗网格与细网格结论一致', out[0].status === out[1].status, `${out[0].status} vs ${out[1].status}`);
  check('两种密度都判成 blocked（球比口大）', out.every(o => o.status === 'blocked'), '');
  check('采样点数与网格密度无关（都按面积取 ~900 点）',
    Math.abs(out[0].checked - out[1].checked) <= 900,
    `${out[0].checked} / ${out[1].checked}`);
}

console.log('\n== D 薄壁也要采到 ==');
{
  /* 只有一片 0.5 mm 薄壁，插件整块在它下方 —— 射线必须撞上这层薄皮 */
  const host = toMesh(C.cube([10, 10, 0.5], true).translate([0, 0, 5.25]), 'wall');
  const plug = toMesh(C.cube([2, 2, 2], true).translate([0, 0, 3]), 'pin');   // 整体在薄壁下方，只靠射线去撞它
  const r = assemblyCheck(host, plug, new THREE.Vector3(0, 0, 1));
  check('0.5 mm 薄壁挡住 → blocked', r.status === 'blocked', `blocked=${r.blocked}`);
  check('薄壁样本被采到（reach 落在薄壁附近）', r.reach > 0 && r.reach < 6, `reach=${r.reach}`);
  host.geometry.dispose(); plug.geometry.dispose();
}

console.log('\n== E unknown 时不许动刀 ==');
{
  const cupMan = C.cylinder(12, 10, 10, 48, false);
  const cav = C.cylinder(9, 7.5, 7.5, 48, false).translate([0, 0, 3]);
  const cupSolid = cupMan.subtract(cav); cav.delete(); cupMan.delete();
  // A straight 7.5 mm bore admits the 7.5 mm ball. Add an actual 5.5 mm lip.
  const outer = C.cylinder(2, 8, 8, 48), inner = C.cylinder(2, 5.5, 5.5, 48);
  const ring = outer.subtract(inner), lip = ring.translate([0, 0, 10]);
  const cup = toMesh(cupSolid.add(lip), 'cup');
  for (const solid of [outer, inner, ring, lip, cupSolid]) solid.delete();
  const ballA = toMesh(C.sphere(7.5, 48).scale([1, 1, 0.45]).translate([0, 0, 6.4]), 'ball');
  const info = analyzeContact(cup, ballA);
  info.normal.set(0, 0, 1);
  const params = { clearance: 0.2, carveSide: 'A', carveMode: 'wall', cutMode: 'none' };

  const hostMan = geoToManifold(cup.geometry);
  const plugMan = geoToManifold(ballA.geometry);
  const broken = { geometry: new THREE.BufferGeometry() };   // 插件几何坏掉 → 检查算不出来
  const w = carveByNeed(hostMan, plugMan, broken, info, params);
  check('插件坏掉 → 停在 unknown', w.stage === 'unknown', `stage=${w.stage} reason=${w.assemble && w.assemble.reason}`);
  check('unknown 不拉柱体（rMax = 0）', w.rMax === 0, `rMax=${w.rMax}`);
  check('unknown 只削了互插那层（没把入口挖开）', w.removed < 60, `${w.removed.toFixed(1)} mm³`);
  check('unknown 不会报成通过', w.assemble && w.assemble.status === 'unknown' && w.assemble.ok === null, '');
  w.man.delete(); w.pieces.forEach(m => { try { m.delete(); } catch (e) {} });
  hostMan.delete(); plugMan.delete();

  /* 同一对正常几何：应当走 blocked → 打通 */
  const h2 = geoToManifold(cup.geometry);
  const p2 = geoToManifold(ballA.geometry);
  const w2 = carveByNeed(h2, p2, ballA, info, params);
  check('正常几何 → 判成 blocked 并打通', w2.stage === 'wall', `stage=${w2.stage}`);
  check('打通后有三态结论 pass', w2.assemble && w2.assemble.status === 'pass', `blocked=${w2.assemble && w2.assemble.blocked}`);
  w2.man.delete(); w2.pieces.forEach(m => { try { m.delete(); } catch (e) {} });
  h2.delete(); p2.delete();
  cup.geometry.dispose(); ballA.geometry.dispose();
}

console.log(`\n通过 ${pass} / 失败 ${fail}`);
if (fail) { console.log('失败项：'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
