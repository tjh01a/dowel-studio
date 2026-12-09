/* v2.15 阶段 4 第二刀：主状态契约
   1) createState() 的字段必须覆盖 main.js 里所有 state.xxx 用法（防「顺手创建」的隐式字段）；
   2) 两次 createState() 不许共享数组 / Set / Vector3（否则两个模型会互相污染）；
   3) resetModelFields() 清模型级字段，但保留会话级偏好与 busy 锁；
   4) 静态普查：src 下任何文件出现 state.<未声明字段> 直接失败。
   用法：node test_state_contract.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { createState, resetModelFields, STATE_KEYS } from './src/workflow/state.js';

let pass = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { pass++; console.log('  ok  ' + n + (x ? '  (' + x + ')' : '')); } else { fail++; console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); } };
const eq = (a, b) => Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((v, i) => v === b[i]) : a === b;

console.log('\n[1] 字段清单');
{
  const s = createState();
  const keys = Object.keys(s);
  check('字段数 ≥ 50', keys.length >= 50, `${keys.length} 个`);
  check('STATE_KEYS 与实例一致', eq([...STATE_KEYS].sort(), [...keys].sort()));
  /* 这 6 个以前是「赋值时顺手创建」的隐式字段，现在必须显式声明 */
  for (const k of ['autoPegs', 'hoverPlan', 'hoverReason', 'lastRes', 'overlap', 'perfSkipped']) {
    check(`隐式字段 ${k} 已显式声明`, Object.prototype.hasOwnProperty.call(s, k), JSON.stringify(s[k]));
  }
  check('嵌套 split 有默认值', s.split && s.split.mode === 'local' && s.split.kerf === 0.2, `mode=${s.split.mode} kerf=${s.split.kerf}`);
  check('split.normal 是 Vector3', s.split.normal && s.split.normal.isVector3 === true);
  check('multiFit 是 Set', s.multiFit instanceof Set);
  check('busy 初始 false', s.busy === false);
  check('step / maxStep 初始 1', s.step === 1 && s.maxStep === 1);
}

console.log('\n[2] 两个实例不共享引用');
{
  const s1 = createState(), s2 = createState();
  s1.parts.push('x');
  s1.multiFit.add('y');
  s1.split.normal.set(9, 9, 9);
  s1.split.radius = 99;
  s1.manual.push(1);
  check('parts 不共享', s2.parts.length === 0);
  check('multiFit 不共享', s2.multiFit.size === 0);
  check('split.normal 不共享', s2.split.normal.x === 1, `x=${s2.split.normal.x}`);
  check('split 标量独立', s2.split.radius === 10);
  check('manual 不共享', s2.manual.length === 0);
}

console.log('\n[3] 换模型复位：清模型级、留会话级、不动锁');
{
  const s = createState();
  /* 造一个「用过的模型」状态 */
  s.parts = [{ name: 'A' }, { name: 'B' }];
  s.dowels = [{ name: 'd' }];
  s.a = s.parts[0]; s.b = s.parts[1];
  s.info = { count: 1180, area: 114 };
  s.overlap = 103.7;
  s.history = [{ oldA: { dispose() {} } }];
  s.splitHistory = [{ prev: {} }];
  s.lastPegs = [{ p: 1 }];
  s.lastRes = { count: 1 };
  s.assemble = { status: 'pass' };
  s.palette = ['#fff'];
  s.multiFit.add(s.parts[0]);
  s.manual.push({ x: 1 });
  s.markers = [{}]; s.rings = [{}]; s.genRings = [{}]; s.autoRings = [{}]; s.plans = [{}];
  s.hoverPlan = { ok: 1 }; s.hoverReason = '太远'; s.hoverPoint = {};
  s.exploded = true; s.explodedObj = {}; s.xray = true; s.xrayParts = [{}];
  s.isolate = true; s.section = true;
  s.step = 4; s.maxStep = 4; s.cutMode = 'plane'; s.splitViewAdjusted = true;
  s.splitPreview = {}; s.splitPreviewMeshes = [{}]; s.cutPreviewMeshes = [{}];
  s.perfSkipped = true;
  /* 会话级：必须保留 */
  s.xrayPref = false;
  s.carveMode = 'wall';
  s.wallDepth = 12;
  s.wallFlip = true;
  s.placeMode = 'manual';
  s.srcName = '手办.fbx';
  s.busy = true;
  s.split.radius = 33;

  resetModelFields(s);

  check('parts / dowels 清空', s.parts.length === 0 && s.dowels.length === 0);
  check('A/B/接口/互嵌清空', s.a === null && s.b === null && s.info === null && s.overlap === null);
  check('历史与撤销栈清空', s.history.length === 0 && s.splitHistory.length === 0);
  check('布点与结果清空', s.lastPegs.length === 0 && s.lastRes === null && s.assemble === null);
  check('标记 / 圈线 / 计划清空', [s.markers, s.rings, s.genRings, s.autoRings, s.plans].every(a => a.length === 0));
  check('悬停瞬时态清空', s.hoverPlan === null && s.hoverReason === '' && s.hoverPoint === null);
  check('视图开关复位', !s.exploded && !s.xray && !s.isolate && !s.section && s.xrayParts.length === 0);
  check('步骤回到 1', s.step === 1 && s.maxStep === 1 && s.cutMode === 'none');
  check('预览缓存清空、降级标记复位', s.splitPreview === null && s.cutPreviewMeshes.length === 0 && s.perfSkipped === false);
  check('multiFit 重新是空 Set', s.multiFit instanceof Set && s.multiFit.size === 0);

  check('保留 X 光偏好', s.xrayPref === false);
  check('保留让位方式与深度', s.carveMode === 'wall' && s.wallDepth === 12 && s.wallFlip === true);
  check('保留布点模式', s.placeMode === 'manual');
  check('保留源文件名', s.srcName === '手办.fbx');
  check('保留切刀半径', s.split.radius === 33);
  check('不动 busy 锁（由 loadFiles 的 finally 管）', s.busy === true);

  const fresh = createState();
  const leftOver = STATE_KEYS.filter(k => {
    const a = s[k], b = fresh[k];
    if (Array.isArray(a) && Array.isArray(b)) return a.length !== 0;
    return false;
  });
  check('没有残留的非空数组', leftOver.length === 0, leftOver.join(', ') || '干净');
}

console.log('\n[4] 静态普查：代码里用的每个 state.xxx 都必须声明过');
{
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) files.push(p);
    }
  };
  walk('src');
  const declared = new Set(STATE_KEYS);
  const known = new Set([...declared, 'split']);   // split 的子字段单独处理
  const unknown = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    /* 前面不是 / . 或字母数字才算：这样 './workflow/state.js' 这种路径不会被误当成字段访问 */
    for (const m of src.matchAll(/(?<![/.\w])state\.([A-Za-z_]\w*)/g)) {
      if (!known.has(m[1])) unknown.push(`${path.basename(f)}: state.${m[1]}`);
    }
  }
  check('没有未声明的 state 字段', unknown.length === 0, unknown.slice(0, 6).join(' | ') || `${files.length} 个文件全过`);

  const main = fs.readFileSync('src/main.js', 'utf8');
  check('main.js 不再自己写字面量', !/^const state = \{/m.test(main));
  check('main.js 用 createState()', /const state = createState\(\)/.test(main));
  check('main.js 换模型走 resetModelFields', /resetModelFields\(state\)/.test(main));
  /* 模型级字段的复位必须只在 resetModelFields 里，main.js 不许再散着写 */
  for (const probe of ['state.parts = []', 'state.history = []', 'state.splitHistory = []', 'state.multiFit = new Set']) {
    check(`main.js 不再散写「${probe}」`, !main.includes(probe));
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
