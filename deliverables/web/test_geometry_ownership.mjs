/* 几何所有权静态普查（v2.16 阶段 4 第三刀前置）
 *
 * 这份测试不跑浏览器、不建几何，只做一件事：把 main.js / geom.js 里每一处
 * `.dispose()` 的「归属」查出来，和契约里写死的白名单对照。
 *
 * 为什么值得这么干：v2.12 那次 `Cannot pass deleted object as a pointer of type Manifold`
 * 不是算法错，是**所有权搞错了** —— 同一个几何被两处当成自己的，先释放的那一处赢，
 * 后一处拿到悬空引用。这类崩溃的共同点是：出错点离真正的原因很远，堆栈指向几何内核，
 * 而罪魁祸手在几百行之外的某个 dispose。
 *
 * 契约（见 docs/阶段4第三刀契约_事件与几何所有权.md）：
 *   R1 谁创建谁释放：几何只由它的所有者 dispose，借来的只读不释放。
 *   R2 换手先验身份：可能别名同一个几何的两处，dispose 前必须用 `!==` 比过。
 *   R3 清理顺序：先 dispose 再清数组（反过来就再也拿不到对象）。
 *   R4 catch 里可以清理，但清理完必须 rethrow，不许把失败吞成「成功」。
 *
 * 用法：
 *   node test_geometry_ownership.mjs           正常跑
 *   node test_geometry_ownership.mjs --report  打印「函数 → dispose 行号」清单
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.join(HERE, 'src', 'main.js');
const GEOM = path.join(HERE, 'src', 'geom.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? '  → ' + extra : ''}`); }
};

/* ---------------------------------------------------------------- 顶层作用域划分
 * 本仓库的风格很规整：顶层声明都从第 0 列开始，函数体以第 0 列的 `}` 收尾。
 * 靠这个就能把「某一行的 dispose 属于哪个函数」算出来，不用真写一个 JS parser。 */
function spans(lines) {
  const out = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    const fn = /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/.exec(L);
    const as = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(L);
    if (fn) { cur = { name: fn[1], start: i + 1, end: lines.length, kind: 'fn' }; out.push(cur); }
    else if (as) { cur = { name: as[1], start: i + 1, end: lines.length, kind: 'var' }; out.push(cur); }
    else if (/^\}[);,\s]*$/.test(L) && cur) { cur.end = i + 1; cur = null; }
  }
  return out;
}

function ownerOf(sp, line) {
  let best = null;
  for (const s of sp) {
    if (line >= s.start && line <= s.end) {
      if (!best || s.start > best.start) best = s;
    }
  }
  return best ? best.name : '(顶层)';
}

function disposeSites(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const sp = spans(lines);
  const sites = [];
  lines.forEach((L, i) => {
    const n = i + 1;
    if (!/\.dispose\(\)/.test(L)) return;
    if (/^\s*(\/\/|\*)/.test(L)) return;       // 注释里的不算
    sites.push({ line: n, owner: ownerOf(sp, n), text: L.trim() });
  });
  return { lines, sp, sites };
}

const main = disposeSites(MAIN);
const geom = disposeSites(GEOM);

if (process.argv.includes('--report')) {
  console.log(`main.js ${main.lines.length} 行，dispose ${main.sites.length} 处`);
  const byOwner = new Map();
  for (const s of main.sites) {
    if (!byOwner.has(s.owner)) byOwner.set(s.owner, []);
    byOwner.get(s.owner).push(s);
  }
  for (const [owner, list] of byOwner) {
    console.log(`\n${owner}  (${list.length})`);
    for (const s of list) console.log(`   ${s.line}: ${s.text}`);
  }
  console.log(`\ngeom.js dispose ${geom.sites.length} 处：` + [...new Set(geom.sites.map(s => s.owner))].join(', '));
  process.exit(0);
}

/* ---------------------------------------------------------------- 白名单
 * 每一项都要说得出「为什么这个函数有权释放几何」。加新函数时请先想清楚所有权，
 * 再往这里加 —— 这份清单是给人看的，不是给编译器看的。 */
const DISPOSE_OWNERS = {
  /* —— 一次性可视化：谁建谁删，只活一次操作或一次参数 —— */
  shapeZoneGeometry: '圈选范围示意体的局部几何，建完就交给 Mesh',
  updateCutShapeVisuals: '切割形状的示意体，换形状时重建',
  disposeCutPreviewMeshes: '切割预览网格，预览失效或换参数时重建',
  updateCutPreview3D: '带 token 的异步预览：token 过期说明用户已经改了参数，把刚算出来的扔掉',
  clearSplitPreviewMeshes: '拆件预览网格',
  runSplitPreview: '拆件预览被新参数顶掉时，释放上一份 kerf',
  applySplitPreview: '预览结果落到零件后，释放旧轮廓线',
  clearGenRings: '生成后画的销钉环',
  clearAutoPreview: '自动布点的预览环',
  clearManual: '手动布点标记',
  removeManualPeg: '删掉单根手动销钉的标记',
  clearCutOff: '切下来的那块示意体',
  setCutOff: '换新的切下块前释放旧的',
  ringSetLine: '画圈模式的线段',
  runRingPreview: '画圈预览被新参数顶掉时释放上一份',

  /* —— 模型级：有权释放「零件几何 / 历史快照几何」的只有这几个 —— */
  clearModel: '换模型：零件几何、关节快照、切割撤销栈一起释放（顺序由 [3] 守）',
  restoreGroup: '撤销一组关节：只释放「当前几何确实已被替换过」的那一份（身份由 [2] 守）',
  undoSplit: '撤销切割：删掉切出来的件与它的材质',
  confirmSplit: '切割撤销栈超过 10 条时丢掉最老的一条快照',

  /* —— 导出：只动临时克隆的材质，几何属于零件，不碰 —— */
  buildFBX: 'FBX 导出前克隆出来的材质，导出后释放',

  /* —— v2.23 A/B 字母贴片：贴图与 SpriteMaterial 都是 makeLetterSprite 里现造的，谁造谁删 —— */
  dropSelTag: '丢掉一块字母贴片：贴片材质与它独有的 CanvasTexture，换选/清空时释放',
  syncSelTags: '贴片放置失败时的兜底释放：东西刚造出来还没挂进场景',
};

const ALLOWED = new Set(Object.keys(DISPOSE_OWNERS));

console.log('\n[1] main.js 的每一处 dispose 都有明确的所有者');
{
  const bad = main.sites.filter(s => !ALLOWED.has(s.owner));
  ok(`main.js 共 ${main.sites.length} 处 dispose，全部落在白名单函数内`, bad.length === 0,
    bad.map(s => `${s.line}@${s.owner}`).join(' '));
  ok('白名单里没有已失效的函数名（函数必须真的还在）', (() => {
    const names = new Set(main.sp.map(s => s.name));
    const dead = [...ALLOWED].filter(n => !names.has(n));
    if (dead.length) console.log('     失效:', dead.join(', '));
    return dead.length === 0;
  })());
}

console.log('\n[2] 零件几何的释放必须先验身份（R2）');
{
  /* v2.19：身份守卫从 main.js 的 restoreGroup 搬进了 workflow/joints.js 的 planRestore()。
     分工变了，规矩没变：
       - 决策（谁该被释放）在 joints.js，可单测（test_joints.mjs 有四种别名情形的行为断言）
       - 释放（.dispose()）在 main.js，且只能执行 plan 里列的，不许自己翻 h.oldA
     所以这里查两件事：planRestore 仍写着全部 `!==`；restoreGroup 没有绕过 plan 自己删。 */
  const jointsPath = path.join(HERE, 'src', 'workflow', 'joints.js');
  const joints = disposeSites(jointsPath);
  const jsrc = joints.lines.join('\n');
  const plan = /export function planRestore\(h\)[\s\S]*?\n\}/.exec(jsrc);
  const planBody = plan ? plan[0] : '';
  ok('找得到 planRestore（守卫的新家）', planBody.length > 0);

  const guards = [
    'curA !== h.oldA', 'curA !== curB', 'curB !== h.oldB', 'curB !== curA',
    'cur !== e.oldGeo', 'cur !== h.oldA', 'cur !== h.oldB',
  ];
  for (const g of guards) ok(`planRestore 有身份守卫 ${g}`, planBody.includes(g));

  const r = main.sp.find(s => s.name === 'restoreGroup');
  const body = r ? main.lines.slice(r.start - 1, r.end).join('\n') : '';
  ok('restoreGroup 从 planRestore 拿计划', /planRestore\(h\)/.test(body));
  ok('★ restoreGroup 只释放计划里列的几何（plan.dispose 循环）',
    /for \(const s of plan\.dispose\)\s*s\.geo\.dispose\(\)/.test(body));
  ok('★ restoreGroup 没有绕过计划自己删（h.oldA / e.oldGeo / curA 都不出现）',
    !/(h\.oldA|h\.oldB|e\.oldGeo|curA|curB)\s*\.dispose\(\)/.test(body));
  ok('★ joints.js 里零 dispose（模块手上没有这个方法，物理上排除误删）',
    joints.sites.length === 0, joints.sites.map(s => s.line + ':' + s.text).join(' '));
}

console.log('\n[3] 清理顺序：先 dispose，再清字段（R3）');
{
  const r = main.sp.find(s => s.name === 'clearModel');
  const end = r ? r.end : 0;
  const inClear = main.sites.filter(s => s.owner === 'clearModel');
  // 网格辅助线（grid）不是模型几何，换模型后才补删是合理的，单独放过
  const modelDisposes = inClear.filter(s => !/\bgrid\b/.test(s.text)).map(s => s.line);
  const reset = main.lines.findIndex((L, i) => i + 1 <= end && /resetModelFields\(state\)/.test(L)) + 1;
  ok('clearModel 里找得到 resetModelFields(state)', reset > 0);
  ok('模型几何的 dispose 全部在 resetModelFields 之前',
    reset > 0 && modelDisposes.length > 0 && Math.max(...modelDisposes) < reset,
    `最后 ${Math.max(...modelDisposes)} / reset ${reset}`);
  const after = inClear.filter(s => s.line > reset && !/\bgrid\b/.test(s.text));
  ok('resetModelFields 之后不再碰模型几何', after.length === 0,
    after.map(s => s.line + ':' + s.text).join(' '));
  // 零件几何在清数组之前释放：parts 循环的 dispose 必须早于 reset
  const partLoop = main.lines.findIndex((L, i) => i + 1 < reset && /for \(const p of state\.parts\)/.test(L)) + 1;
  ok('先遍历释放 state.parts 的几何，再清数组', partLoop > 0 && partLoop < reset, `loop@${partLoop}`);
}

console.log('\n[4] catch 里不许把主几何释放掉，也不许把失败吞成成功（R4）');
{
  /* 说明：catch 里清理临时对象（预览网格、外扩用的中间几何）是合理写法 ——
     `try { geo.dispose(); } catch (e) {}` 这种清理失败本来就不该让主流程崩。
     真正不能接受的是两件事：
       1. 在 catch 里把**主几何**（A / B / Ah / Bh / 关节快照 oldA / oldB）释放掉：
          一旦失败路径把上一份可用模型删了，用户就没有模型了（计划书：失败必须保留上次可用模型）。
       2. 布尔运算失败还继续往下走 —— 必须 throw。
  */
  const stripLineComments = (src) => src.replace(/\/\/[^\n]*/g, m => ' '.repeat(m.length));

  const catchBlocks = (data) => {
    const src = data.lines.join('\n');
    const masked = stripLineComments(src);
    const lineStarts = [0];
    for (let i = 0; i < masked.length; i++) if (masked[i] === '\n') lineStarts.push(i + 1);
    const blocks = [];
    const re = /\bcatch\s*(\([^)]*\))?\s*\{/g;
    let m;
    while ((m = re.exec(masked))) {
      const open = masked.indexOf('{', m.index + 5);
      let depth = 0, end = -1;
      for (let i = open; i < masked.length; i++) {
        if (masked[i] === '{') depth++;
        else if (masked[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
      }
      if (end > 0) blocks.push({ start: m.index, end, body: src.slice(open, end + 1) });
    }
    return { blocks, lineStarts };
  };

  const MASTER_RELEASE = /\bdel\(\s*(?:A|B|Ah|Bh)\s*\)|(?:\boldA|\boldB)\s*\.dispose\(\)|\b(?:A|B|Ah|Bh)\.dispose\(\)/;
  const audit = (label, data) => {
    const { blocks, lineStarts } = catchBlocks(data);
    const bad = [];
    for (const s of data.sites) {
      const col = data.lines[s.line - 1].indexOf('.dispose()');
      const pos = lineStarts[s.line - 1] + col;
      const b = blocks.find(b => pos >= b.start && pos <= b.end);
      if (b && MASTER_RELEASE.test(b.body)) bad.push(s.line);
    }
    ok(`${label}：${blocks.length} 个 catch 块里没有一处释放主几何`, bad.length === 0, bad.join(' '));
    return blocks.length;
  };
  const mb = audit('main.js', main);
  const gb = audit('geom.js', geom);
  ok('确实扫到了 catch 块（防空跑）', mb >= 5 && gb >= 10, `main ${mb} / geom ${gb}`);

  const { GeometryScope } = await import('./src/boolean/resources.js');
  const scope = new GeometryScope();
  let deletes = 0, releases = 0;
  const handle = { delete() { deletes++; } };
  const returned = { dispose() { releases++; } };
  scope.own(handle);
  scope.own(handle);
  scope.take(scope.own(returned));
  scope.close();
  scope.close();
  ok('临时实体只释放一次，已交给调用方的网格保留', deletes === 1 && releases === 0);

}

console.log('\n[5] 已知真 bug 的形态不许回来');
{
  const src = main.lines.join('\n');
  ok('main.js 不再自己造 object URL（统一走 saveBlob）', !/createObjectURL/.test(src));
  const g = geom.lines.join('\n');
  const gen = geom.sp.find(s => s.name === 'generate');
  const gbody = gen ? geom.lines.slice(gen.start - 1, gen.end).join('\n') : '';
  /* v2.12：verify 块被插在 del(A)/del(B) 之后，于是 overlapAfter 恒为 null，
     而且一旦真去算就会「拿已删对象做布尔」直接抛错。规则：复核必须在最后一次释放之前。 */
  const idxInter = gbody.indexOf('A.intersect(B)');
  const idxLastDel = gbody.lastIndexOf('finally { scope.close(); }');
  ok('generate() 的复核（A.intersect(B)）在最终资源释放之前',
    idxInter > 0 && idxLastDel > 0 && idxInter < idxLastDel, `intersect@${idxInter} del@${idxLastDel}`);
  ok('generate() 里 verify.overlapAfter 有真实赋值（不是恒 null）',
    /overlapAfter\s*=\s*\+volumeOf\(inter,/.test(gbody));
  ok('geom.js 的 bvhCache 仍是 WeakMap（跟着几何一起回收）',
    /bvhCache\s*=\s*new WeakMap\(\)/.test(g));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
