import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import JSZip from 'jszip';
import { initManifold, geoToManifold, manifoldToGeometry } from '../src/core/manifoldEngine.js';
import { bakeMaterialColorsToGeometry } from '../src/core/colorSystem.js';
import { analyzeContact, generateJointAssembly, verifyAssembly } from '../src/core/assemblySolver.js';
import { computeLiveCrossSection, cutMeshAndJoinery, layoutDowelsBesideModel, previewContourCut, computeAllCutContoursWorld, sliceByPlaneKeepOptions, orientContactInfoForPair } from '../src/core/stlCutter.js';
import { fitCutterFromRing, planeFromScreenLine } from '../src/core/smartCutter.js';
import { computeAutoPinSize, evaluatePinAt, planPinsOnJoint } from '../src/core/pinGenerator.js';
import { parse3MF } from '../src/io/threemfParser.js';
import { export3MF } from '../src/io/modelExporter.js';
import { loadModelFiles } from '../src/io/modelLoader.js';

let passed = 0;
let failed = 0;

function assert(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${name}${detail ? ` (${detail})` : ''}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${name}${detail ? ` (${detail})` : ''}`);
  }
}

const wasmPath = path.resolve('node_modules/manifold-3d/manifold.wasm');
const wasm = await initManifold(wasmPath);
const M = wasm.Manifold;

function manToMesh(man, name) {
  const geo = manifoldToGeometry(man);
  man.delete();
  const mesh = new THREE.Mesh(geo);
  mesh.name = name;
  return mesh;
}

/* ==========================================================================
   TEST 1: 痛点 1 — 深度倒扣球窝装不进 vs 全程扫掠让位真正可装入
   ========================================================================== */
console.log('\n=== 测试 1：深度倒扣预分件（对比 仅贴形 vs 全程扫掠让位）===');
{
  // Build deep socket cup (outer r=12, inner cavity r=8, narrow lip r=5.5 at z=16..20)
  let cup = M.cylinder(20, 12, 12, 64, false);
  const cav = M.cylinder(17, 8, 8, 64, false).translate([0, 0, 3]);
  let t = cup.subtract(cav); cav.delete(); cup.delete(); cup = t;
  const lipOuter = M.cylinder(4, 8, 8, 64, false).translate([0, 0, 16]);
  const lipInner = M.cylinder(4.2, 5.5, 5.5, 64, false).translate([0, 0, 15.9]);
  const lip = lipOuter.subtract(lipInner); lipOuter.delete(); lipInner.delete();
  t = cup.add(lip); lip.delete(); cup.delete(); cup = t;

  // Build ball-stem plug seated deep inside cup (ball r=7.8 at z=10, stem r=4.5 up to z=28)
  const ball = M.sphere(7.8, 48).translate([0, 0, 10]);
  const stem = M.cylinder(18, 4.5, 4.5, 48, false).translate([0, 0, 10]);
  const plugMan = ball.add(stem); ball.delete(); stem.delete();

  const meshB = manToMesh(cup, 'host_cup');
  const meshA = manToMesh(plugMan, 'plug_ball');

  const info = analyzeContact(meshA, meshB, 1.5);
  assert('接触面识别成功', !!info && info.count >= 10, info ? `pts=${info.count}` : 'null');

  // 1A: Static shape-only carving should STILL be blocked by the narrow lip!
  const shapeRes = generateJointAssembly(meshA, meshB, info, {
    carveMode: 'shape',
    carveSide: 'B',
    clearance: 0.2,
    pinType: 'none',
  });
  assert('仅贴形消互嵌：仍被倒扣卡死（复现旧痛点）', shapeRes.verify.ok === false, shapeRes.verify.reason);

  // 1B: Our new Stepped Swept-Channel Carving + Dowel Pin MUST pass full-travel assembly!
  const sweepRes = generateJointAssembly(meshA, meshB, info, {
    carveMode: 'sweep',
    carveSide: 'B',
    clearance: 0.2,
    pinType: 'dowel',
    pinShape: 'hex',
    pinDiameter: 3.0,
    pinDepth: 4.0,
    sizeTol: 0.2,
    pinCount: 1,
  });
  assert('全程扫掠让位 + 六角销钉：装配实测完全通过', sweepRes.verify.ok === true, sweepRes.verify.reason);
  assert('生成独立销钉数量正确', sweepRes.dowelGeos.length === 1, `count=${sweepRes.dowelGeos.length}`);

  // 1C: Integral Plug (一体插销) MUST also pass full-travel assembly!
  const plugRes = generateJointAssembly(meshA, meshB, info, {
    carveMode: 'sweep',
    carveSide: 'B',
    clearance: 0.2,
    pinType: 'plug',
    pinShape: 'circle',
    pinDiameter: 3.0,
    pinDepth: 4.0,
    sizeTol: 0.2,
    pinCount: 1,
  });
  assert('全程扫掠让位 + 一体插销：装配实测完全通过', plugRes.verify.ok === true, plugRes.verify.reason);
}

/* ==========================================================================
   TEST 2: 痛点 2 — GLB 贴图颜色 & 3MF colorgroup / paint_color 切割导出不掉色
   ========================================================================== */
console.log('\n=== 测试 2：GLB 贴图颜色 & 3MF 切割与导出颜色保留 ===');
{
  // 2A: Simulate a UV-textured GLB mesh (left half Red #FF0000, right half Blue #0000FF)
  const boxGeo = new THREE.BoxGeometry(20, 20, 20, 4, 4, 4);
  const texW = 4, texH = 2;
  const rgba = new Uint8Array(texW * texH * 4);
  for (let y = 0; y < texH; y++) {
    for (let x = 0; x < texW; x++) {
      const o = (y * texW + x) * 4;
      if (x < 2) { rgba[o] = 255; rgba[o + 1] = 20; rgba[o + 2] = 20; rgba[o + 3] = 255; }
      else { rgba[o] = 20; rgba[o + 1] = 80; rgba[o + 2] = 255; rgba[o + 3] = 255; }
    }
  }
  const dataTex = new THREE.DataTexture(rgba, texW, texH, THREE.RGBAFormat);
  const mat = new THREE.MeshStandardMaterial({ map: dataTex, color: 0xffffff });
  const glbMesh = new THREE.Mesh(boxGeo, mat);
  glbMesh.name = 'colored_glb_part';

  const bakedGeo = bakeMaterialColorsToGeometry(glbMesh, boxGeo.clone());
  assert('GLB 贴图烘焙到顶点色成功', !!bakedGeo.attributes.color && bakedGeo.userData.hasBakedColor === true);

  // Cut the colored GLB mesh in half and add a pin
  const cutRes = cutMeshAndJoinery(
    { name: 'colored_glb_part', geometry: bakedGeo },
    { center: new THREE.Vector3(0, 0, 0), normal: new THREE.Vector3(0, 0, 1), localOnly: false, kerf: 0 },
    { pinType: 'dowel', pinDiameter: 3.0, pinDepth: 4.0, sizeTol: 0.2, pinCount: 1 },
  );
  assert('GLB 切割后两半均保留顶点色', !!cutRes.geoA.attributes.color && !!cutRes.geoB.attributes.color);

  // Export to 3MF without pre-existing palette (previously turned all gray!)
  const mfBytes = await export3MF([
    { name: 'part_A', geometry: cutRes.geoA },
    { name: 'part_B', geometry: cutRes.geoB },
    { name: 'pin_1', geometry: cutRes.dowelGeos[0] },
  ]);
  const reParsed = await parse3MF(mfBytes.buffer);
  assert('GLB 导出 3MF 再回读：调色板含红蓝双色（非全灰）', reParsed.palette.length >= 2, `palette=${reParsed.palette.join(',')}`);
  assert('GLB 导出 3MF 再回读：3 个部件完整', reParsed.parts.length === 3, `parts=${reParsed.parts.length}`);

  // 2B: Test 3MF with <m:colorgroup> extension
  const cgZip = new JSZip();
  cgZip.file('3D/3dmodel.model', `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">
  <resources>
    <m:colorgroup id="5">
      <m:color color="#FF3300FF"/>
      <m:color color="#00CC66FF"/>
    </m:colorgroup>
    <object id="2" name="cg_box" type="model" pid="5" pindex="0">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="10" y="10" z="0"/><vertex x="0" y="10" z="0"/>
          <vertex x="0" y="0" z="10"/><vertex x="10" y="0" z="10"/><vertex x="10" y="10" z="10"/><vertex x="0" y="10" z="10"/>
        </vertices>
        <triangles>
          <triangle v1="0" v2="2" v3="1" pid="5" p1="0"/><triangle v1="0" v2="3" v3="2" pid="5" p1="0"/>
          <triangle v1="4" v2="5" v3="6" pid="5" p1="1"/><triangle v1="4" v2="6" v3="7" pid="5" p1="1"/>
          <triangle v1="0" v2="1" v3="5" pid="5" p1="0"/><triangle v1="0" v2="5" v3="4" pid="5" p1="0"/>
          <triangle v1="2" v2="3" v3="7" pid="5" p1="1"/><triangle v1="2" v2="7" v3="6" pid="5" p1="1"/>
          <triangle v1="1" v2="2" v3="6" pid="5" p1="0"/><triangle v1="1" v2="6" v3="5" pid="5" p1="0"/>
          <triangle v1="3" v2="0" v3="4" pid="5" p1="1"/><triangle v1="3" v2="4" v3="7" pid="5" p1="1"/>
        </triangles>
      </mesh>
    </object>
  </resources>
  <build><item objectid="2"/></build>
</model>`);
  const cgBuf = await cgZip.generateAsync({ type: 'arraybuffer' });
  const cgRes = await parse3MF(cgBuf);
  assert('3MF <m:colorgroup> 解析成功', cgRes.parts.length === 1 && cgRes.palette.includes('#FF3300') && cgRes.palette.includes('#00CC66'),
    `palette=${cgRes.palette.join(',')}`);
}

/* ==========================================================================
   TEST 3: 痛点 3 — 单体 STL 零锯缝整件切割 & 局部圆盘保护切割 + 2D截面
   ========================================================================== */
console.log('\n=== 测试 3：单体 STL 零锯缝整切 & 局部圆盘切割 ===');
{
  // 3A: Zero-kerf whole split preserves 100% volume
  const cyl = M.cylinder(40, 10, 10, 48, true);
  const origVol = cyl.volume();
  const cylMesh = manToMesh(cyl, 'single_stl');

  const sec = computeLiveCrossSection(cylMesh.geometry, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 1), 15, true);
  assert('2D 实时截面轮廓有效', sec.valid && Math.abs(sec.area - Math.PI * 100) < 15, `area=${sec.area}`);

  const wholeRes = cutMeshAndJoinery(
    cylMesh,
    { center: new THREE.Vector3(0, 0, 0), normal: new THREE.Vector3(0, 0, 1), localOnly: false, kerf: 0 },
    { pinType: 'none' },
  );
  assert('整件零锯缝切割：总体积无损失', Math.abs(wholeRes.volA + wholeRes.volB - origVol) < 1.0,
    `sum=${(wholeRes.volA + wholeRes.volB).toFixed(1)}, orig=${origVol.toFixed(1)}`);

  // 3B: Local disc cut on U-shaped model (two pillars joined at base) cuts ONLY left pillar!
  const leftPillar = M.cylinder(30, 6, 6, 32, false).translate([-15, 0, 0]);
  const rightPillar = M.cylinder(30, 6, 6, 32, false).translate([15, 0, 0]);
  const baseBar = M.cube([42, 12, 6], true).translate([0, 0, 3]);
  const uSolid = M.union([leftPillar, rightPillar, baseBar]);
  leftPillar.delete(); rightPillar.delete(); baseBar.delete();
  const uMesh = manToMesh(uSolid, 'u_model');

  const localRes = cutMeshAndJoinery(
    uMesh,
    { center: new THREE.Vector3(-15, 0, 18), normal: new THREE.Vector3(0, 0, 1), localOnly: true, radius: 10, kerf: 0.05 },
    { pinType: 'dowel', pinDiameter: 3.0, pinDepth: 4.0, sizeTol: 0.2, pinCount: 1 },
  );
  assert('局部圆盘切割：仅切断左柱，右柱保持完整', localRes.volB > 1000 && localRes.volA > 5000,
    `cutOff=${localRes.volB}, mainBody=${localRes.volA}`);
  assert('局部切割同步生成销钉并可平放热床', localRes.dowelGeos.length === 1);
  const laid = layoutDowelsBesideModel(localRes.dowelGeos, new THREE.Box3(new THREE.Vector3(-20, -6, 0), new THREE.Vector3(20, 6, 30)));
  assert('销钉自动平放至 Z=0 热床', Math.abs(laid[0].boundingBox.min.z) < 0.05, `minZ=${laid[0].boundingBox.min.z.toFixed(3)}`);
}

/* ==========================================================================
   TEST 4: 真实工作区模型实测（未拆分stl.stl）
   ========================================================================== */
const realStlPath = path.resolve('../未拆分stl.stl');
if (fs.existsSync(realStlPath)) {
  console.log('\n=== 测试 4：工作区真实模型实测（未拆分stl.stl）===');
  const buf = fs.readFileSync(realStlPath);
  const fakeFile = {
    name: '未拆分stl.stl',
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
  const loaded = await loadModelFiles([fakeFile], () => {}, { targetHeightMm: 200 });
  assert('真实 STL 加载并缩放至 200mm 成功', loaded.parts.length === 1);
  const geo = loaded.parts[0].geometry;
  geo.computeBoundingBox();
  const size = geo.boundingBox.getSize(new THREE.Vector3());
  assert('真实 STL 高度已归一到 200mm', Math.abs(size.z - 200) < 0.5, `size=${size.toArray().map(n => n.toFixed(1)).join('x')}`);

  const mid = geo.boundingBox.getCenter(new THREE.Vector3());
  const sec = computeLiveCrossSection(geo, mid, new THREE.Vector3(0, 0, 1), 120, false);
  assert('真实 STL 2D 截面计算成功', sec.valid && sec.area > 10, `area=${sec.area} mm², loops=${sec.loops.length}`);
}

/* ==========================================================================
   TEST 5: 智能贴形切刀（紧邻双柱 1.5mm 间距：划线切 + 表面画圈切零误切）
   ========================================================================== */
console.log('\n=== 测试 5：一刀划线 & 表面画圈（单轮廓贴形零误切）===');
{
  const leftP = M.cylinder(30, 6, 6, 36, false).translate([0, 0, 0]);
  const rightP = M.cylinder(30, 6, 6, 36, false).translate([13.5, 0, 0]); // gap = 13.5 - 12 = 1.5 mm!
  const base = M.cube([26, 12, 6], false).translate([-6, -6, 0]);
  const twin = M.union([leftP, rightP, base]);
  leftP.delete(); rightP.delete(); base.delete();
  const twinMesh = manToMesh(twin, 'twin_tight');

  // 5A: Screen line swipe across left cylinder with wide radius covering right cylinder
  const line = planeFromScreenLine(
    new THREE.Vector3(-8, 0, 18),
    new THREE.Vector3(8, 0, 18),
    new THREE.Vector3(0, -1, 0),
  );
  assert('屏幕划线推导切面成功', !!line && Math.abs(Math.abs(line.normal.z) - 1) < 0.01);

  const prev = previewContourCut(twinMesh, {
    center: line.center,
    normal: line.normal,
    radius: 25,
    localOnly: true,
    contourFit: true,
    selectMode: 'line',
    segA: line.segA,
    segB: line.segB,
    kerf: 0.06,
  }, { computeSolid: true });
  assert('划线预览锁定单轮廓并避开紧邻右柱', prev.valid && prev.avoidedCount === 1 && prev.safeOffset <= 0.85,
    `avoided=${prev.avoidedCount}, safeOffset=${prev.safeOffset}`);
  assert('划线预览预测已分离出左柱上半段', prev.separated === true && prev.pendingVol > 1000 && prev.pendingVol < 1600,
    `pendingVol=${prev.pendingVol}`);

  const lineCut = cutMeshAndJoinery(twinMesh, {
    center: line.center,
    normal: line.normal,
    radius: 25,
    localOnly: true,
    contourFit: true,
    selectMode: 'line',
    segA: line.segA,
    segB: line.segB,
    kerf: 0.06,
  }, { pinType: 'none' });
  const smallVol = Math.min(lineCut.volA, lineCut.volB);
  const bigVol = Math.max(lineCut.volA, lineCut.volB);
  assert('划线实切：仅切断左柱，右柱（距 1.5mm）零误切', smallVol > 1000 && smallVol < 1600 && bigVol > 5000,
    `cutOff=${smallVol}, body=${bigVol}`);

  // 5B: Half-ring arc (~200 deg) drawn around left cylinder surface -> auto fit + cut
  const ringPts = [];
  const ringNrm = [];
  for (let i = 0; i <= 20; i++) {
    const a = -0.3 + (i / 20) * (Math.PI * 1.15);
    ringPts.push(new THREE.Vector3(Math.cos(a) * 6, Math.sin(a) * 6, 18));
    ringNrm.push(new THREE.Vector3(Math.cos(a), Math.sin(a), 0));
  }
  const fit = fitCutterFromRing(ringPts, ringNrm, { camDir: new THREE.Vector3(0, -1, 0) });
  assert('半圈画圈拟合切面与圆心成功', fit.ok && Math.abs(fit.ringRadius - 6) < 0.3 && fit.coverage >= 180,
    `r=${fit.ringRadius}, cov=${fit.coverage}%`);
  const ringCut = cutMeshAndJoinery(twinMesh, {
    center: fit.center,
    normal: fit.normal,
    radius: 25,
    localOnly: true,
    contourFit: true,
    selectMode: 'ring',
    kerf: 0.06,
  }, { pinType: 'none' });
  const rSmall = Math.min(ringCut.volA, ringCut.volB);
  assert('画圈实切：仅切下左柱且邻柱完好', rSmall > 1000 && rSmall < 1600 && ringCut.avoidedCount === 1,
    `cutOff=${rSmall}, avoided=${ringCut.avoidedCount}`);
}

/* ==========================================================================
   TEST 6: 模型大小自适应销钉尺寸 & 防穿模保护（小件 / 薄件 / 巨型 800mm 模型）
   ========================================================================== */
console.log('\n=== 测试 6：自适应销钉大小匹配 & 防穿模 ===');
{
  const makePair = (r, h) => {
    const a = manToMesh(M.cylinder(h, r, r, 48, false).translate([0, 0, -h]), 'a');
    const b = manToMesh(M.cylinder(h, r, r, 48, false).translate([0, 0, 0]), 'b');
    const info = {
      center: new THREE.Vector3(0, 0, 0),
      normal: new THREE.Vector3(0, 0, 1),
      u: new THREE.Vector3(1, 0, 0),
      v: new THREE.Vector3(0, 1, 0),
      hullRadius: r,
      area: Math.PI * r * r,
      pts: [new THREE.Vector3(0, 0, 0)],
    };
    return { a, b, info };
  };

  // 6A: Small mini (r=6, h=14)
  const mini = makePair(6, 14);
  const fMini = computeAutoPinSize(mini.a.geometry, mini.b.geometry, mini.info, new THREE.Vector3(0, 0, 1), 1);
  assert('小模型自动匹配粗壮易打印销钉（Ø4.0~6.5mm 且不穿模）',
    fMini.ok && fMini.pinDiameter >= 4.0 && fMini.pinDiameter <= 6.5 && fMini.pinDepth >= 6.0 && fMini.remainA >= 1.0 && fMini.remainB >= 1.0,
    `Ø=${fMini.pinDiameter}, depth=${fMini.pinDepth}, remain=${fMini.remainA}/${fMini.remainB}`);

  // 6B: Wide thin slab (r=40, thickness ONLY 6mm per side!)
  const thin = makePair(40, 6);
  const fThin = computeAutoPinSize(thin.a.geometry, thin.b.geometry, thin.info, new THREE.Vector3(0, 0, 1), 1);
  assert('宽薄件自动限深防穿透（剩壁 >= 1.0mm）',
    fThin.ok && fThin.pinDepth < 5.0 && fThin.remainA >= 1.0 && fThin.remainB >= 1.0,
    `Ø=${fThin.pinDiameter}, depth=${fThin.pinDepth}, remain=${fThin.remainA}/${fThin.remainB}`);

  // 6C: Giant 800mm octopus-scale head (r=175, area ~96,211 mm², h=300)
  const giant = makePair(175, 300);
  const fGiant = computeAutoPinSize(giant.a.geometry, giant.b.geometry, giant.info, new THREE.Vector3(0, 0, 1), 1);
  assert('巨型章鱼模型自动匹配大销钉（Ø>=30mm 且零穿模）',
    fGiant.ok && fGiant.pinDiameter >= 30 && fGiant.pinDepth >= 30 && fGiant.remainA >= 10 && fGiant.remainB >= 10,
    `Ø=${fGiant.pinDiameter}, depth=${fGiant.pinDepth}, remain=${fGiant.remainA}/${fGiant.remainB}`);

  // 6D: Verify raycast handles giant model (>500mm) safely
  const giantCut = evaluatePinAt(giant.a.geometry.boundsTree, giant.b.geometry.boundsTree, giant.info.center, new THREE.Vector3(0, 0, 1), fGiant);
  assert('超 500mm 巨型模型射线壁厚检测不穿透', giantCut.ok && giantCut.remainA > 200 && giantCut.remainB > 200,
    `remain=${giantCut.remainA}/${giantCut.remainB}`);
}

/* ==========================================================================
   TEST 7: 切片软件风格「切平底面 / 自由切片」（零锯缝 + 保色 + 贴热床）
   ========================================================================== */
console.log('\n=== 测试 7：切片软件风格保色自由切片 / 切平底面 ===');
{
  // Multi-color box (red bottom / blue top) sitting at Z = 0..20
  const box = new THREE.BoxGeometry(24, 24, 20, 4, 4, 4);
  box.translate(0, 0, 10);
  const nonIdx = box.toNonIndexed();
  const pos = nonIdx.attributes.position;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i);
    if (z < 10) { col[i * 3] = 1; col[i * 3 + 1] = 0.08; col[i * 3 + 2] = 0.08; }
    else { col[i * 3] = 0.08; col[i * 3 + 1] = 0.3; col[i * 3 + 2] = 1; }
  }
  nonIdx.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mesh = new THREE.Mesh(nonIdx);
  mesh.name = 'color_octopus_sim';

  const loops = computeAllCutContoursWorld(mesh.geometry, new THREE.Vector3(0, 0, 2), new THREE.Vector3(0, 0, 1));
  assert('自由切片全轮廓预览成功', loops.valid && loops.loopCount === 1 && loops.totalArea > 500,
    `loops=${loops.loopCount}, area=${loops.totalArea}`);

  // 7A: Trim uneven bottom 2mm (keep upper only, drop cut face flat to Z=0)
  const trimRes = sliceByPlaneKeepOptions(
    mesh,
    { center: new THREE.Vector3(0, 0, 2), normal: new THREE.Vector3(0, 0, 1) },
    { keepUpper: true, keepLower: false, upperToBed: true, flipUpper: false },
  );
  assert('切平底面：仅保留上半部分并丢弃底片', !!trimRes.upperGeo && !trimRes.lowerGeo);
  assert('切平底面：切面已精确贴合热床 Z=0', Math.abs(trimRes.upperGeo.boundingBox.min.z) < 0.05 && Math.abs(trimRes.upperGeo.boundingBox.max.z - 18) < 0.05,
    `z=[${trimRes.upperGeo.boundingBox.min.z.toFixed(2)}, ${trimRes.upperGeo.boundingBox.max.z.toFixed(2)}]`);
  assert('切平底面：完整保留顶点色', !!trimRes.upperGeo.attributes.color);

  // Round-trip export to 3MF and verify red + blue both survive!
  const mfBytes = await export3MF([{ name: 'trimmed', geometry: trimRes.upperGeo }]);
  const rep = await parse3MF(mfBytes.buffer);
  assert('切平底面导出 3MF 回读：多色完整保留', rep.palette.length >= 2 && rep.parts.length === 1,
    `palette=${rep.palette.join(',')}`);

  // 7B: Keep both halves flat on build plate side-by-side
  const bothRes = sliceByPlaneKeepOptions(
    mesh,
    { center: new THREE.Vector3(0, 0, 10), normal: new THREE.Vector3(0, 0, 1) },
    { keepUpper: true, keepLower: true, upperToBed: true, lowerToBed: true, flipLower: true },
  );
  assert('保留上下两件并自动平放热床且互不重叠',
    !!bothRes.upperGeo && !!bothRes.lowerGeo &&
    Math.abs(bothRes.upperGeo.boundingBox.min.z) < 0.05 &&
    Math.abs(bothRes.lowerGeo.boundingBox.min.z) < 0.05 &&
    bothRes.lowerGeo.boundingBox.min.x > bothRes.upperGeo.boundingBox.max.x + 5,
    `gap=${(bothRes.lowerGeo.boundingBox.min.x - bothRes.upperGeo.boundingBox.max.x).toFixed(1)}mm`);
  // 7C: Strict regression test — painted 3MF (paint_color) through sliceByPlaneKeepOptions + export3MF + re-parse!
  // Without MeshBVH { indirect: true }, geo.index got reordered in place along X=0 and scrambled faceMaskId!
  const pBox = new THREE.BoxGeometry(20, 20, 20, 4, 4, 4).toNonIndexed();
  pBox.translate(0, 0, 10);
  const pCount = pBox.attributes.position.count;
  const pSeq = new Uint32Array(pCount);
  for (let i = 0; i < pCount; i++) pSeq[i] = i;
  pBox.setIndex(new THREE.BufferAttribute(pSeq, 1));
  const pTri = pCount / 3;
  const pMask = new Uint32Array(pTri);
  const pCol = new Float32Array(pCount * 3);
  for (let t = 0; t < pTri; t++) {
    const cx = (pBox.attributes.position.getX(t * 3) + pBox.attributes.position.getX(t * 3 + 1) + pBox.attributes.position.getX(t * 3 + 2)) / 3;
    const isLeft = cx < 0;
    pMask[t] = isLeft ? 1 : 2; // 1="4" (red), 2="8" (blue)
    for (let k = 0; k < 3; k++) {
      const o = (t * 3 + k) * 3;
      pCol[o] = isLeft ? 1 : 0.05;
      pCol[o + 1] = 0.05;
      pCol[o + 2] = isLeft ? 0.05 : 1;
    }
  }
  pBox.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
  pBox.userData = { faceMaskId: pMask, maskTable: ['', '4', '8'], baseExtruder: 1 };
  const paintedMesh = new THREE.Mesh(pBox);

  const pTrim = sliceByPlaneKeepOptions(
    paintedMesh,
    { center: new THREE.Vector3(0, 0, 2), normal: new THREE.Vector3(0, 0, 1) },
    { keepUpper: true, keepLower: false, upperToBed: true },
  );
  const pBytes = await export3MF([{ name: 'painted_cut', geometry: pTrim.upperGeo }], { paletteHex: ['#FF1111', '#1144FF'] });
  const pZip = await JSZip.loadAsync(pBytes);
  const pXml = await pZip.file('3D/3dmodel.model').async('string');
  assert('3MF 导出使用标准 <m:colorgroup> 且不含冲突裸 paint_color',
    pXml.includes('<m:colorgroup id="1">') && !pXml.includes('paint_color='));
  const pRe = await parse3MF(pBytes.buffer);
  const rg = pRe.parts[0].geometry;
  const rPos = rg.attributes.position;
  const rCol = rg.attributes.color;
  let scrambled = 0;
  const rTri = rPos.count / 3;
  for (let t = 0; t < rTri; t++) {
    const cx = (rPos.getX(t * 3) + rPos.getX(t * 3 + 1) + rPos.getX(t * 3 + 2)) / 3;
    if (Math.abs(cx) < 0.8) continue;
    const r = rCol.getX(t * 3);
    const b = rCol.getZ(t * 3);
    if ((cx < -0.8 && !(r > b)) || (cx > 0.8 && !(b > r))) scrambled++;
  }
  assert('paint_color 切片导出往返：左右双色 0 错乱（<m:colorgroup> 精确 RGB）',
    scrambled === 0 && rTri > 0, `scrambled=${scrambled}/${rTri}`);
}

/* ==========================================================================
   TEST 8: 150mm (15cm) 默认统一高度缩放 & 150mm 基准自动销径（含窄长截面）
   ========================================================================== */
console.log('\n=== 测试 8：150mm 默认导入缩放 & 150mm 基准自动销径 ===');
{
  // 8A: Export a 40mm cube to 3MF and re-load via loadModelFiles with default opts -> must scale to 150mm!
  const rawCube = manToMesh(M.cube([20, 30, 40], false), 'tall_box');
  const cube3mf = await export3MF([{ name: 'tall_box', geometry: rawCube.geometry }]);
  const loadedDefault = await loadModelFiles([{
    name: 'test_150.3mf',
    arrayBuffer: async () => cube3mf.buffer.slice(cube3mf.byteOffset, cube3mf.byteOffset + cube3mf.byteLength),
  }]);
  const sz150 = loadedDefault.parts[0].geometry.boundingBox.getSize(new THREE.Vector3());
  assert('3MF 默认导入自动等比缩放到总高 150mm',
    loadedDefault.scaledToHeightMm === 150 && Math.abs(sz150.z - 150) < 0.2 && Math.abs(sz150.x - 75) < 0.2,
    `size=${sz150.toArray().map(n => n.toFixed(1)).join('x')}`);

  // 8B: 150mm model with 1100mm² cut (like octopus head, r=18.7mm) -> Ø6.5mm / depth 8.0mm (within 2.5~8mm, 3.5~10mm)
  const octA = manToMesh(M.cylinder(55, 18.7, 18.7, 48, false).translate([0, 0, 95]), 'oct_head');
  const octB = manToMesh(M.cylinder(95, 18.7, 18.7, 48, false).translate([0, 0, 0]), 'oct_body');
  const octInfo = {
    center: new THREE.Vector3(0, 0, 95),
    normal: new THREE.Vector3(0, 0, -1),
    u: new THREE.Vector3(1, 0, 0),
    v: new THREE.Vector3(0, 1, 0),
    hullRadius: 18.7,
    area: Math.PI * 18.7 * 18.7,
    pts: [new THREE.Vector3(0, 0, 95)],
  };
  const fOct = computeAutoPinSize(octA.geometry, octB.geometry, octInfo, new THREE.Vector3(0, 0, -1), 1, { modelHeightMm: 150 });
  assert('150mm 模型 1100mm² 切口：自动销径落在 8.0~14.0mm、深 10.0~18.0mm 且防穿模',
    fOct.ok && fOct.pinDiameter >= 8.0 && fOct.pinDiameter <= 14.0 && fOct.pinDepth >= 10.0 && fOct.pinDepth <= 18.0 && fOct.remainA >= 1.0 && fOct.remainB >= 1.0,
    `Ø=${fOct.pinDiameter}, depth=${fOct.pinDepth}, remain=${fOct.remainA}/${fOct.remainB}`);

  // 8C: 150mm model with narrow elongated 50x12mm oval cut -> must NOT oversize based on area alone!
  const ovalA = manToMesh(M.cube([50, 12, 50], false).translate([-25, -6, 100]), 'oval_a');
  const ovalB = manToMesh(M.cube([50, 12, 100], false).translate([-25, -6, 0]), 'oval_b');
  const ovalHull = [[-25, -6], [25, -6], [25, 6], [-25, 6]];
  const ovalInfo = {
    center: new THREE.Vector3(0, 0, 100),
    normal: new THREE.Vector3(0, 0, -1),
    u: new THREE.Vector3(1, 0, 0),
    v: new THREE.Vector3(0, 1, 0),
    hull: ovalHull,
    hullRadius: Math.hypot(25, 6),
    area: 50 * 12,
    pts: ovalHull.map(([x, y]) => new THREE.Vector3(x, y, 100)),
  };
  const fOval = computeAutoPinSize(ovalA.geometry, ovalB.geometry, ovalInfo, new THREE.Vector3(0, 0, -1), 1, { modelHeightMm: 150 });
  assert('150mm 窄长截面（50×12mm）：按窄边自动控径且零穿壁',
    fOval.ok && fOval.pinDiameter >= 4.0 && fOval.pinDiameter <= 7.0 && fOval.remainA >= 1.0 && fOval.remainB >= 1.0,
    `Ø=${fOval.pinDiameter}, depth=${fOval.pinDepth}, effR=${fOval.effR}`);
}

/* ==========================================================================
   TEST 9: 专项回归测试（粗壮非对称销钉 / 法向颠倒伪阻挡 / 4色涂色3MF导出）
   ========================================================================== */
console.log('\n=== 测试 9：用户实测三项 Bug 专项回归测试 ===');
{
  // 9A: Octopus tentacle arm cut (area ~90 mm², r=5.35mm, tA=18.2mm, tB=6.8mm, modelHeightMm=150)
  const armA = manToMesh(M.cylinder(18.2, 5.35, 5.35, 48, false).translate([0, 0, -18.2]), 'arm_limb');
  const armB = manToMesh(M.cylinder(6.8, 5.35, 5.35, 48, false).translate([0, 0, 0]), 'arm_body');
  const armInfo = {
    center: new THREE.Vector3(0, 0, 0),
    normal: new THREE.Vector3(0, 0, 1),
    u: new THREE.Vector3(1, 0, 0),
    v: new THREE.Vector3(0, 1, 0),
    hullRadius: 5.35,
    area: Math.PI * 5.35 * 5.35,
    pts: [new THREE.Vector3(0, 0, 0)],
  };
  const fArm = computeAutoPinSize(armA.geometry, armB.geometry, armInfo, new THREE.Vector3(0, 0, 1), 1, { modelHeightMm: 150 });
  const armRes = generateJointAssembly(armA, armB, armInfo, {
    ...fArm,
    carveMode: 'none',
    carveSide: 'B',
    pinType: 'dowel',
    pinShape: 'circle',
    pinCount: 1,
  });
  assert('9A 章鱼臂 90mm² 切口：自动销径粗壮易打印（Ø>=4.0mm, 长>=10mm）且防穿模',
    fArm.ok && fArm.pinDiameter >= 4.0 && armRes.pinStats[0]?.pinLen >= 10.0 && fArm.remainA >= 1.0 && fArm.remainB >= 1.0,
    `Ø=${fArm.pinDiameter}, depth=${fArm.pinDepth}, pinLen=${armRes.pinStats[0]?.pinLen}, remain=${fArm.remainA}/${fArm.remainB}`);
  assert('9A 章鱼臂真实装配：通过全程无阻挡检测', armRes.verify.ok === true, armRes.verify.reason);

  // 9B: bodyIsA=true (limb on +n, body on -n) swapped into (meshA=limb, meshB=body) -> orientContactInfoForPair fixes normal!
  const bigBody = M.cylinder(20, 8, 8, 48, false).translate([0, 0, -20]);
  const smallLimb = M.cylinder(8, 5.35, 5.35, 48, false).translate([0, 0, 0]);
  const bodyMesh = manToMesh(bigBody, 'body_main');
  const limbMesh = manToMesh(smallLimb, 'limb_cut');
  const rawCutInfo = {
    center: new THREE.Vector3(0, 0, 0),
    normal: new THREE.Vector3(0, 0, 1), // points body -> limb (reversed when limb is A!)
    u: new THREE.Vector3(1, 0, 0),
    v: new THREE.Vector3(0, 1, 0),
    hullRadius: 5.35,
    area: Math.PI * 5.35 * 5.35,
    pts: [new THREE.Vector3(0, 0, 0)],
  };
  const fixedInfo = orientContactInfoForPair(limbMesh, bodyMesh, rawCutInfo);
  const swapRes = generateJointAssembly(limbMesh, bodyMesh, fixedInfo, {
    carveMode: 'none',
    carveSide: 'B',
    pinType: 'dowel',
    pinDiameter: 4.0,
    pinDepth: 5.0,
    sizeTol: 0.2,
    depthTol: 0.1,
    pinCount: 1,
  });
  assert('9B 法向修正后切下小块装配无阻挡报错（extractDir 指向远离主体）',
    fixedInfo.normal.z < -0.9 && swapRes.verify.ok === true,
    `normalZ=${fixedInfo.normal.z.toFixed(2)}, verify=${swapRes.verify.reason}`);

  // 9C: 4-color painted 3MF + 1 unpainted dowel -> export stays 4 colors in <m:colorgroup> without bare paint_color
  const octPalette = ['#000000', '#FFFFFF', '#C12E1F', '#8A1C1C'];
  const cGeo = new THREE.BoxGeometry(10, 10, 10, 2, 2, 2).toNonIndexed();
  const cCount = cGeo.attributes.position.count;
  const cSeq = new Uint32Array(cCount);
  for (let i = 0; i < cCount; i++) cSeq[i] = i;
  cGeo.setIndex(new THREE.BufferAttribute(cSeq, 1));
  const cTri = cCount / 3;
  const cMask = new Uint32Array(cTri);
  const cCol = new Float32Array(cCount * 3);
  const maskTable = ['', '4', '8', '0C', '1C'];
  for (let t = 0; t < cTri; t++) {
    const slot = (t % 4) + 1;
    cMask[t] = slot;
    const col = new THREE.Color(octPalette[slot - 1]);
    for (let k = 0; k < 3; k++) {
      const o = (t * 3 + k) * 3;
      cCol[o] = col.r; cCol[o + 1] = col.g; cCol[o + 2] = col.b;
    }
  }
  cGeo.setAttribute('color', new THREE.BufferAttribute(cCol, 3));
  cGeo.userData = { faceMaskId: cMask, maskTable, baseExtruder: 1 };
  const pinGeo = manifoldToGeometry(M.cylinder(6, 2, 2, 24, true));

  const outBytes = await export3MF([
    { name: 'octopus_body', geometry: cGeo },
    { name: '销钉_1', geometry: pinGeo },
  ], { paletteHex: octPalette });
  const outZip = await JSZip.loadAsync(outBytes);
  const outXml = await outZip.file('3D/3dmodel.model').async('string');
  const colorMatches = outXml.match(/<m:color color="[^"]+"\/>/g) || [];
  assert('9C 4色涂色模型+无色销钉：导出保持 4 色（不追加第5色、无 paint_color）',
    colorMatches.length === 4 && !outXml.includes('paint_color=') && !outZip.file('Metadata/project_settings.config'),
    `colors=${colorMatches.length}`);
  const parsedOut = await parse3MF(outBytes.buffer);
  assert('9C 4色导出回读：精确还原 4 种原色',
    parsedOut.palette.length === 4 &&
    octPalette.every((hex) => parsedOut.palette.includes(hex)),
    `palette=${parsedOut.palette.join(',')}`);
}

/* ==========================================================================
   TEST 10: 多尾分叉切口（双侧孔深自动平衡 + 自动避开薄 V 谷 + 10mm 大销可放）
   ========================================================================== */
console.log('\n=== 测试 10：双侧孔深平衡 / 自动避薄 V 谷 / 10mm 大销 ===');
{
  // 10A: Thin A (2.4mm) vs Thick B (18mm) -> must balance holeB instead of 1.3mm vs 10.2mm!
  const thinA = manToMesh(M.cylinder(2.4, 12, 12, 48, false).translate([0, 0, -2.4]), 'thin_tail');
  const thickB = manToMesh(M.cylinder(18, 12, 12, 48, false).translate([0, 0, 0]), 'thick_body');
  const evBal = evaluatePinAt(
    thinA.geometry.boundsTree || (await import('../src/core/manifoldEngine.js')).bvhOf(thinA.geometry),
    thickB.geometry.boundsTree || (await import('../src/core/manifoldEngine.js')).bvhOf(thickB.geometry),
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, 1),
    { pinDiameter: 6.0, pinDepth: 10.0, sizeTol: 0.2, depthTol: 0.15 },
  );
  assert('10A 薄尾(2.4mm)配厚身(18mm)：双侧孔深自动平衡（不再出现 1.3 vs 10.2）',
    evBal.ok && evBal.balanced && evBal.holeB <= Math.max(evBal.holeA * 1.5, evBal.holeA + 2.0) + 0.05 && evBal.remainA >= 1.0 && evBal.remainB >= 1.0,
    `holeA=${evBal.holeA.toFixed(2)}, holeB=${evBal.holeB.toFixed(2)}, remain=${evBal.remainA}/${evBal.remainB}`);

  // 10B: Forked tail root — thin center V-valley (2.4mm) + thick side tail stem (12mm at x=+6)
  const basePlate = M.cylinder(2.4, 13, 13, 48, false).translate([0, 0, -2.4]);
  const sideStem = M.cylinder(12, 5.5, 5.5, 36, false).translate([6, 0, -12]);
  const forkedA = manToMesh(M.union([basePlate, sideStem]), 'forked_tail');
  basePlate.delete(); sideStem.delete();
  const solidB = manToMesh(M.cylinder(18, 13, 13, 48, false).translate([0, 0, 0]), 'solid_body');
  const hullPts = [];
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    hullPts.push([Math.cos(a) * 13, Math.sin(a) * 13]);
  }
  const forkedInfo = {
    center: new THREE.Vector3(0, 0, 0),
    normal: new THREE.Vector3(0, 0, 1),
    u: new THREE.Vector3(1, 0, 0),
    v: new THREE.Vector3(0, 1, 0),
    hull: hullPts,
    hullRadius: 13,
    area: Math.PI * 13 * 13,
    pts: hullPts.map(([x, y]) => new THREE.Vector3(x, y, 0)),
  };
  const planned = planPinsOnJoint(forkedA.geometry, solidB.geometry, forkedInfo, new THREE.Vector3(0, 0, 1), {
    pinType: 'dowel',
    pinDiameter: 5.0,
    pinDepth: 8.0,
    sizeTol: 0.2,
    depthTol: 0.15,
    pinCount: 1,
  });
  const p0 = planned.plans[0];
  assert('10B 仿六尾分叉切口：自动避开中心薄谷，选到偏心厚尾根（holeA >= 5mm）',
    !!p0 && p0.holeA >= 5.0 && p0.point.x > 2.0 && p0.remainA >= 1.0 && p0.remainB >= 1.0,
    p0 ? `posX=${p0.point.x.toFixed(1)}, holeA=${p0.holeA.toFixed(1)}, holeB=${p0.holeB.toFixed(1)}` : 'no plan');

  // 10C: 10mm (1cm) pin on 397mm² (r=11.2mm) undrilled solid cut fits cleanly!
  const c10A = manToMesh(M.cylinder(12, 11.2, 11.2, 48, false).translate([0, 0, -12]), 'c10_a');
  const c10B = manToMesh(M.cylinder(18, 11.2, 11.2, 48, false).translate([0, 0, 0]), 'c10_b');
  const ev10 = evaluatePinAt(
    (await import('../src/core/manifoldEngine.js')).bvhOf(c10A.geometry),
    (await import('../src/core/manifoldEngine.js')).bvhOf(c10B.geometry),
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, 1),
    { pinDiameter: 10.0, pinDepth: 10.0, sizeTol: 0.2, depthTol: 0.15 },
  );
  assert('10C 397mm² 切口未打孔状态下可顺利放下 10mm (1cm) 大销钉',
    ev10.ok && ev10.holeA >= 9.5 && ev10.holeB >= 9.5 && ev10.remainA >= 1.0 && ev10.remainB >= 1.0,
    `holeA=${ev10.holeA?.toFixed(1)}, holeB=${ev10.holeB?.toFixed(1)}, remain=${ev10.remainA}/${ev10.remainB}`);
}

/* ==========================================================================
   TEST 11: Bambu 原生 3MF 双模式导出（保留原生项目配置免二次配色匹配）
   ========================================================================== */
console.log('\n=== 测试 11：Bambu 原生 3MF 无弹窗直出往返测试 ===');
{
  const fakeProjectSettings = JSON.stringify({
    filament_colour: ['#A6A9AA', '#000000', '#D6001C', '#F277C6'],
    printer_model: 'Bambu Lab A2L',
    version: '02.09.02.65',
  }, null, 2);
  const srcZip = new JSZip();
  srcZip.file('3D/3dmodel.model', `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">
  <metadata name="Application">BambuStudio-02.09.02.65</metadata>
  <metadata name="BambuStudio:3mfVersion">1</metadata>
  <resources>
    <object id="1" name="snail" type="model">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0"/><vertex x="20" y="0" z="0"/><vertex x="20" y="20" z="0"/><vertex x="0" y="20" z="0"/>
          <vertex x="0" y="0" z="20"/><vertex x="20" y="0" z="20"/><vertex x="20" y="20" z="20"/><vertex x="0" y="20" z="20"/>
        </vertices>
        <triangles>
          <triangle v1="0" v2="2" v3="1" paint_color="4"/><triangle v1="0" v2="3" v3="2" paint_color="4"/>
          <triangle v1="4" v2="5" v3="6" paint_color="1C"/><triangle v1="4" v2="6" v3="7" paint_color="1C"/>
          <triangle v1="0" v2="1" v3="5" paint_color="8"/><triangle v1="0" v2="5" v3="4" paint_color="8"/>
          <triangle v1="2" v2="3" v3="7" paint_color="0C"/><triangle v1="2" v2="7" v3="6" paint_color="0C"/>
          <triangle v1="1" v2="2" v3="6" paint_color="4"/><triangle v1="1" v2="6" v3="5" paint_color="4"/>
          <triangle v1="3" v2="0" v3="4" paint_color="1C"/><triangle v1="3" v2="4" v3="7" paint_color="1C"/>
        </triangles>
      </mesh>
    </object>
  </resources>
  <build><item objectid="1"/></build>
</model>`);
  srcZip.file('Metadata/project_settings.config', fakeProjectSettings);
  const srcBuf = await srcZip.generateAsync({ type: 'arraybuffer' });

  const parsed = await parse3MF(srcBuf);
  assert('11A 解析 Bambu 原生 3MF 时提取 bambuSource 元数据',
    !!parsed.bambuSource && parsed.bambuSource.application === 'BambuStudio-02.09.02.65' && parsed.bambuSource.projectSettingsText.includes('Bambu Lab A2L'));

  const snailMesh = new THREE.Mesh(parsed.parts[0].geometry);
  const trimmed = sliceByPlaneKeepOptions(
    snailMesh,
    { center: new THREE.Vector3(10, 10, 2), normal: new THREE.Vector3(0, 0, 1) },
    { keepUpper: true, keepLower: false, upperToBed: true },
  );
  const exported = await export3MF([{ name: 'snail', geometry: trimmed.upperGeo }], {
    paletteHex: parsed.palette,
    bambuSource: parsed.bambuSource,
  });
  const outZip = await JSZip.loadAsync(exported);
  const outXml = await outZip.file('3D/3dmodel.model').async('string');
  const outPs = await outZip.file('Metadata/project_settings.config')?.async('string');
  const outMs = await outZip.file('Metadata/model_settings.config')?.async('string');

  assert('11B Bambu 原生源导出保留 BambuStudio 头、完整 project_settings 与 paint_color（免二次配色匹配）',
    outXml.includes('<metadata name="Application">BambuStudio-02.09.02.65</metadata>') &&
    outXml.includes('<metadata name="BambuStudio:3mfVersion">1</metadata>') &&
    outXml.includes('paint_color=') &&
    !outXml.includes('<m:colorgroup') &&
    outPs === fakeProjectSettings &&
    !!outMs && outMs.includes('<plate>'));

  const reparsed = await parse3MF(exported.buffer);
  assert('11C Bambu 原生导出再回读：4色耗材与 paint_color 完整无损',
    reparsed.palette.length === 4 && !!reparsed.parts[0].geometry.userData.faceMaskId && !!reparsed.bambuSource,
    `palette=${reparsed.palette.join(',')}`);
}

console.log(`\n测试汇总：${passed} 通过 / ${failed} 失败`);
if (failed > 0) process.exit(1);
