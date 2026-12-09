/* v2.17 阶段 4 第三刀：布点模块（决策 + 话术）的回归
 *
 * 这两块原来都长在 main.js 的 updateAutoPreview() 里，验证「这对零件会自动把销钉
 * 放在哪、界面会怎么说」只能开浏览器点一遍。现在可以在 Node 里直接断言。
 */
import * as THREE from 'three';
import { initManifold, analyzeContact, geoToManifold } from './src/geom.js';
import { proposeAutoPeg, previewPlanOf } from './src/pins/propose.js';
import { previewNote } from './src/pins/notes.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const wasm = await initManifold('./node_modules/manifold-3d/manifold.wasm');
const C = wasm.Manifold;

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? '  → ' + extra : ''}`); }
};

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

/* 两块同样的方块上下对贴：接口是干净的平面，法线 ±Z —— 拿来测「中心能不能放」和「切面上能不能放」 */
const boxUp = toMesh(C.cube([20, 20, 10], true).translate([0, 0, 5]), 'upper');
const boxDown = toMesh(C.cube([20, 20, 10], true).translate([0, 0, -5]), 'lower');

const params = {
  type: 'dowel', style: 'prism', shape: 'circle',
  depth: 4, depthTol: 0.1, size: 2, sizeTol: 0.2, count: 1, clearance: 0.2,
  clearInterference: false, carveSide: 'A', carveMode: 'shape', wallDepth: null, wallFlip: false,
  cutMode: 'none', cutSize: 16, cutTiltU: 0, cutTiltV: 0, cutOffset: 0,
};

console.log('\n[1] 造件与接口');
const info = analyzeContact(boxUp, boxDown);
ok('两方块对贴能找到接触点', !!info && info.count > 4, info ? 'count=' + info.count : 'null');
ok('接口法线沿 Z（|nz| ≈ 1）', !!info && Math.abs(Math.abs(info.normal.z) - 1) < 0.05,
  info ? info.normal.toArray().map(v => v.toFixed(2)).join(',') : '');

console.log('\n[2] 普通模式：决策给出位置与轴向');
const dec = proposeAutoPeg({ a: boxUp, b: boxDown, info, params, cutMode: 'none' });
ok('给出一个决定对象', !!dec && !!dec.plan);
ok('planMode 为 false', dec.planeMode === false);
ok('plan.ok = true', dec.plan.ok === true, dec.plan.reason || '');
ok('点落在接触中心附近（< 3 mm）', !!dec.point && dec.point.distanceTo(info.center) < 3,
  dec.point ? dec.point.distanceTo(info.center).toFixed(2) : 'null');
ok('moved 与点的距离一致',
  Math.abs(dec.moved - dec.point.distanceTo(info.center)) < 1e-6);
ok('两根孔深都为正', dec.plan.holeA > 0 && dec.plan.holeB > 0,
  `${dec.plan.holeA?.toFixed?.(2)} / ${dec.plan.holeB?.toFixed?.(2)}`);
ok('有轴向（axis 或兜底法线）', !!(dec.plan.axis || dec.n));
ok('edge 是已知取值', ['center', 'contact', 'edge', 'plane'].includes(dec.edge), dec.edge);

const pv = previewPlanOf(dec, params);
ok('previewPlanOf 记下了这一根（预览 = 生成）',
  !!pv && pv.p.distanceTo(dec.point) < 1e-9 && pv.n.dot(dec.plan.axis || dec.n) > 0.999);
ok('previewPlanOf 带上了参数', pv.size === params.size && pv.depth === params.depth);

console.log('\n[3] 平面切割模式：只认切面');
const decPlane = proposeAutoPeg({ a: boxUp, b: boxDown, info, params, cutMode: 'plane' });
ok('planeMode 为 true', decPlane.planeMode === true);
ok('平面模式下成功时 edge 必须是 plane（不允许退回普通路径）',
  decPlane.plan.ok ? decPlane.edge === 'plane' : true, `ok=${decPlane.plan.ok} edge=${decPlane.edge}`);
ok('平面模式失败也一定给原因', decPlane.plan.ok || !!decPlane.plan.reason, decPlane.plan.reason || '');
ok('平面模式下锚点真的落在切面上（这对件切面在 z=0）',
  !decPlane.plan.ok || Math.abs(decPlane.point.z) < 0.6,
  decPlane.point ? decPlane.point.z.toFixed(2) : 'null');

console.log('\n[4] 放不下时：有原因，不糊弄');
{
  /* 情况一：接触面轮廓退化（hull 空）→ 根本没候选点 */
  const infoFlat = { ...info, hull: [] };
  const decNone = proposeAutoPeg({ a: boxUp, b: boxDown, info: infoFlat, params, cutMode: 'none' });
  ok('没有接触轮廓 → 判定放不下', decNone.plan.ok === false, `ok=${decNone.plan.ok}`);
  ok('失败原因是「接触面太小」而不是空', decNone.plan.reason === '接触面太小', decNone.plan.reason || '空');

  /* 情况二：平面切割模式下，切面偏到模型外面 → 切面上打不进去 */
  const decFar = proposeAutoPeg({
    a: boxUp, b: boxDown, info, params: { ...params, cutOffset: 60 }, cutMode: 'plane',
  });
  ok('切面偏出模型 → 判定放不下', decFar.plan.ok === false, `ok=${decFar.plan.ok}`);
  ok('切面失败也带非空原因', typeof decFar.plan.reason === 'string' && decFar.plan.reason.length > 0,
    decFar.plan.reason || '空');
}

console.log('\n[5] 话术：四种状态都说对了话');
{
  const good = { planeMode: false, moved: 1.2, edge: 'contact', off: false,
    plan: { ok: true, holeA: 4.1, holeB: 4.1, len: 8.6, limited: false } };
  let n = previewNote(good, { params, clearFit: true, cutMode: 'none' });
  ok('普通成功 → good 样式', n.cls === 'fit-note good');
  ok('普通成功 → 说了位置、孔径、孔深、销长',
    n.html.includes('已挪到最近的配合点') && n.html.includes('Ø2.20') &&
    n.html.includes('4.1') && n.html.includes('8.6'));
  ok('勾了消除互嵌 → 说明已按修好的配合面试放', n.html.includes('消除互嵌后的配合面试放'));

  const center = previewNote({ ...good, moved: 0, edge: 'center' }, { params, cutMode: 'none' });
  ok('中心位置 → 文案是「接触面中心」', center.html.includes('接触面中心'));
  ok('没勾消除互嵌 → 不提示已消除互嵌', !center.html.includes('消除互嵌后的配合面试放'));

  const offDec = { planeMode: false, moved: 5.7, edge: 'edge', off: true,
    plan: { ok: true, holeA: 4.1, holeB: 1.0, len: 5.5 } };
  n = previewNote(offDec, { params });
  ok('兜底方案 → warn 样式', n.cls === 'fit-note warn');
  ok('兜底方案 → 明说「没有穿过配合面」并给出下一步',
    n.html.includes('没有穿过配合面') && n.html.includes('手动放置'));

  const thin = previewNote({ planeMode: false, moved: 0, edge: 'center', off: false,
    plan: { ok: true, holeA: 1.0, holeB: 4.1, len: 5.5, limited: true } }, { params });
  ok('薄壁 → 提示咬得浅且指出是哪一边',
    thin.html.includes('壁薄') && thin.html.includes('A 只有 1.0 mm'));

  const planeOk = previewNote({ planeMode: true, moved: 0, edge: 'plane', off: false,
    plan: { ok: true, holeA: 4.1, holeB: 4.1, len: 8.0 } }, { params, cutMode: 'plane' });
  ok('平面模式成功 → 强调「销钉垂直于切面」', planeOk.html.includes('销钉垂直于切面'));

  const planeFar = previewNote({ planeMode: true, moved: 6.3, edge: 'plane', off: false,
    plan: { ok: true, holeA: 4.1, holeB: 4.1, len: 8.0 } }, { params });
  ok('锚点离中心远 → 说明中心是空腔', planeFar.html.includes('锚点在切面上离接触中心 6.3 mm'));

  const failPlane = previewNote({ planeMode: true, plan: { ok: false, reason: '这个切面上两件都咬不住', needSize: 22 } }, { params });
  ok('切面失败 → warn + 给出需要的切面尺寸',
    failPlane.cls === 'fit-note warn' && failPlane.html.includes('22 mm'));

  const failPlain = previewNote({ planeMode: false, plan: { ok: false, reason: '接触面太小' } }, { params });
  ok('普通失败 → warn + 建议改参数或换手动',
    failPlain.cls === 'fit-note warn' && failPlain.html.includes('手动放置'));
}

console.log('\n[6] 任何外部文字都要转义（innerHTML 安全）');
{
  const n = previewNote({ planeMode: false, plan: { ok: false, reason: '<img src=x onerror=alert(1)>' } }, { params });
  ok('失败原因里的标签被转义', !n.html.includes('<img') && n.html.includes('&lt;img'));
  const n2 = previewNote({ planeMode: true, plan: { ok: false, reason: `"'&<>` } }, { params });
  ok('引号与尖括号都被转义', !/[<>]/.test(n2.html.replace(/<\/?(b|br|span)[^>]*>/g, '')));
}

console.log('\n[7] 模块保持纯净 + main.js 真的搬完了');
{
  const read = (p) => fs.readFileSync(path.join(HERE, p), 'utf8');
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  for (const f of ['src/pins/propose.js', 'src/pins/notes.js']) {
    const code = strip(read(f));
    ok(`${f} 不碰 DOM / state`, !/\$\(|\bdocument\b|\bwindow\b/.test(code) && !/\bstate\./.test(code));
  }
  const main = read('src/main.js');
  ok('main.js 里不再有布点文案（已搬到 pins/notes.js）',
    !main.includes('自动位置：<b>') && !main.includes('平面切割：<b>销钉垂直于切面</b>'));
  ok('main.js 里不再自己算自动布点（已搬到 pins/propose.js）',
    !main.includes('placePegsOnCutPlane(bvhA') && !main.includes("reason: '接触面太小' }"));
  ok('main.js 调用后台试放 / previewNote / previewPlanOf',
    main.includes("runJoint('pins'") && main.includes('previewNote(dec') && main.includes('previewPlanOf(dec'));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
