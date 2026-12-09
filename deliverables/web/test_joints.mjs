/* v2.19 阶段 4 第三刀：历史模块（workflow/joints.js）的回归
 *
 * 这段逻辑原来散在 main.js 的七个函数里，错一次的代价是把用户的模型删空
 * （几何被提前 dispose，下一次布尔直接 Cannot pass deleted object）。
 * 所以这里测的重点不是「函数能不能跑」，是**四种别名情形下该不该释放**：
 *   - A / B 共用一份几何        → 只许释放一次
 *   - 当前几何就是快照本身      → 绝对不许释放（那是撤销要恢复的目标）
 *   - extras 的旧几何 = A 的旧几何 → 同样只许一次
 *   - 正常替换过                → 必须释放，否则显存里的快照永远不回收
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  makeJoint, totalPegs, lastPositions, extraCount, findPairIndex,
  rollbackTo, rollbackPair, recordsTouching, planRestore, snapshotGeometries,
  changedParts, dowelsFor, historyRowsHTML,
} from './src/workflow/joints.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? '  → ' + extra : ''}`); }
};

/* 假几何：带 dispose 计数，用来证明「模块只决策、不释放」 */
const G = (id) => ({ id, disposed: 0, dispose() { this.disposed++; } });
const part = (name, geo) => ({ name, geometry: geo });
const joint = (a, b, oldA, oldB, more = {}) => makeJoint({ a, b, oldA, oldB, ...more });

console.log('\n[1] 记录结构：字段冻结，别随手加');
{
  const j = makeJoint({ a: 'A', b: 'B', oldA: 'ga', oldB: 'gb' });
  /* v2.24：几何六字段之后追加 id,status,issues,createdAt,disabled（给人看的元数据） */
  ok('字段顺序 = 几何六项 + id,status,issues,createdAt,disabled',
    Object.keys(j).join(',') === 'a,b,oldA,oldB,dowels,extras,params,positions,placeMode,id,status,issues,createdAt,disabled',
    Object.keys(j).join(','));
  ok('默认值：dowels/extras 是空数组、positions 空、placeMode=auto',
    Array.isArray(j.dowels) && j.dowels.length === 0 &&
    Array.isArray(j.extras) && j.extras.length === 0 &&
    j.positions.length === 0 && j.placeMode === 'auto');
  ok('v2.24 默认元数据：id 空、状态待校验、未禁用', j.id === '' && j.status === 'warn' &&
    Array.isArray(j.issues) && j.issues.length === 0 && j.disabled === false);
  ok('每条记录拿到自己的数组（不是共享同一个空数组）', (() => {
    const x = makeJoint({}), y = makeJoint({});
    x.dowels.push(1);
    return y.dowels.length === 0;
  })());
  ok('传进来的东西原样保留（不克隆，几何是引用语义）', (() => {
    const g = G('g');
    const k = makeJoint({ a: 'A', b: 'B', oldA: g, oldB: g, positions: [1, 2] });
    return k.oldA === g && k.positions.length === 2;
  })());
}

console.log('\n[2] planRestore：四种别名情形（这一段错一次就删用户模型）');
{
  /* ① 正常替换过：当前几何是新的，快照是旧的 → 释放新的、换回旧的 */
  {
    const gOldA = G('a-old'), gOldB = G('b-old'), gNewA = G('a-new'), gNewB = G('b-new');
    const a = part('A', gNewA), b = part('B', gNewB);
    const plan = planRestore(joint(a, b, gOldA, gOldB));
    ok('正常替换 → 释放 A、B 两份新几何', plan.dispose.length === 2 &&
      plan.dispose.some(s => s.geo === gNewA) && plan.dispose.some(s => s.geo === gNewB));
    ok('正常替换 → 每份释放都带理由（不是裸的 geo）',
      plan.dispose.every(s => typeof s.why === 'string' && s.why.length > 4));
    ok('正常替换 → 换回顺序是 A 再 B', plan.assign.length === 2 &&
      plan.assign[0][0] === a && plan.assign[0][1] === gOldA &&
      plan.assign[1][0] === b && plan.assign[1][1] === gOldB);
    ok('★ 模块只决策不释放：假几何的 dispose 计数全是 0',
      gNewA.disposed === 0 && gNewB.disposed === 0 && gOldA.disposed === 0 && gOldB.disposed === 0);
  }

  /* ② 当前几何 === 快照：说明这一组其实没换成新几何（同一对反复生成的开头），绝不能放 */
  {
    const gOldA = G('a-old'), gOldB = G('b-old');
    const a = part('A', gOldA), b = part('B', gOldB);
    const plan = planRestore(joint(a, b, gOldA, gOldB));
    ok('★ 当前几何就是快照 → 一份都不释放（释放了就没原样可还）', plan.dispose.length === 0);
    ok('当前几何就是快照 → 仍然要赋值（幂等，不造成额外影响）', plan.assign.length === 2);
  }

  /* ③ A / B 共用同一份几何：两个守卫都会挡住，宁可漏一份也绝不误删。
        真正需要去重兜底的是「让位件的当前几何和 A 的当前几何是同一份」，见下面 ④ 后面那条。 */
  {
    const shared = G('shared'), gOldA = G('a-old'), gOldB = G('b-old');
    const a = part('A', shared), b = part('B', shared);
    const plan = planRestore(joint(a, b, gOldA, gOldB));
    ok('★ A/B 别名同一几何 → 一份都不释放（分不清谁还在用，就不删）',
      plan.dispose.length === 0);
    ok('A/B 别名时两张嘴仍然各自换回自己的原样', plan.assign.length === 2);
  }
  /* ③b 两个零件当前几何相同（A 与让位件）→ 去重后只释放一次，不会二次释放 */
  {
    const shared = G('shared'), gOldA = G('a-old'), gOldB = G('b-old');
    const a = part('A', shared), b = part('B', gOldB);
    const c = part('C', shared);
    const plan = planRestore(joint(a, b, gOldA, gOldB, { extras: [{ part: c, oldGeo: G('c-old') }] }));
    ok('★ A 与让位件当前几何相同 → 去重成一次释放（二次释放会让 WebGL 缓冲计数走偏）',
      plan.dispose.filter(s => s.geo === shared).length === 1, `n=${plan.dispose.length}`);
  }

  /* ④ extras 的当前几何 === A 的旧几何：这份是「撤销目标」，不能放 */
  {
    const gOldA = G('a-old'), gOldB = G('b-old'), gNewA = G('a-new');
    const a = part('A', gNewA), b = part('B', gOldB);
    const c = part('C', gOldA);              // C 现在挂的就是 A 的旧几何
    const plan = planRestore(joint(a, b, gOldA, gOldB, { extras: [{ part: c, oldGeo: G('c-old') }] }));
    ok('★ 让位件的当前几何 = A 的旧几何 → 不释放（那是 A 要还回去的那份）',
      !plan.dispose.some(s => s.geo === gOldA));
    ok('同一情形下 A 的新几何仍然照放', plan.dispose.some(s => s.geo === gNewA));
    ok('assign 顺序 A → B → extras（先还主件再还附件）',
      plan.assign.map(x => x[0].name).join(',') === 'A,B,C');
  }

  /* ⑤ extras 正常替换 → 释放 + 换回 */
  {
    const gOldA = G('a-old'), gOldB = G('b-old');
    const c = part('C', G('c-new'));
    const cOld = G('c-old');
    const plan = planRestore(joint(part('A', gOldA), part('B', gOldB), gOldA, gOldB,
      { extras: [{ part: c, oldGeo: cOld }] }));
    ok('让位件正常替换 → 释放它的新几何', plan.dispose.length === 1 && plan.dispose[0].geo === c.geometry);
    ok('让位件正常替换 → 理由里点出是哪一件', /C/.test(plan.dispose[0].why), plan.dispose[0].why);
  }

  /* ⑥ 空 / 残缺记录：不炸 */
  {
    ok('planRestore(null) 不炸，返回空计划',
      (() => { const p = planRestore(null); return p.dispose.length === 0 && p.assign.length === 0 && p.dowels.length === 0; })());
    ok('a 为 null 的记录不炸（退化成只还 B）', (() => {
      const gB = G('b');
      const p = planRestore({ a: null, b: part('B', gB), oldA: null, oldB: gB, dowels: [] });
      return p.assign.length === 1 && p.dispose.length === 0;
    })());
    ok('extras 里混进 null 也不炸', (() => {
      const gA = G('a');
      const p = planRestore({ a: part('A', gA), b: null, oldA: gA, oldB: null, extras: [null, undefined], dowels: [] });
      return p.assign.length === 1;
    })());
  }

  /* ⑦ 销钉清单是副本：调用方改了不影响记录 */
  {
    const d = [{ n: 1 }, { n: 2 }];
    const h = joint(null, null, null, null, { dowels: d });
    const p = planRestore(h);
    p.dowels.pop();
    ok('plan.dowels 是副本，弹掉不影响记录里的销钉', h.dowels.length === 2);
  }
}

console.log('\n[3] 栈操作：回退一律从栈顶往下，不许跳过中间');
{
  const A1 = part('A1'), B1 = part('B1'), A2 = part('A2'), B2 = part('B2'), A3 = part('A3'), B3 = part('B3');
  const mk = () => [joint(A1, B1), joint(A2, B2), joint(A3, B3)];

  ok('findPairIndex 找到第 2 组', (() => { const s = mk(); return findPairIndex(s, A2, B2) === 1; })());
  ok('findPairIndex 找不到 → -1', findPairIndex(mk(), A1, B2) === -1);
  ok('findPairIndex 认的是「同一对」，不是任一件', findPairIndex(mk(), A2, B1) === -1);

  {
    const s = mk();
    const r = rollbackPair(s, A2, B2);
    ok('★ 回退中间那组 → 后面那组一起弹出（否则销钉插在不存在的孔里）',
      r.found && r.removed.length === 2 && r.extra === 1);
    ok('removed 顺序从栈顶往下（第 3 组在前）', r.removed[0] === s[s.length - 1] || r.removed[0].a === A3);
    ok('回退后栈里只剩第 1 组', s.length === 1 && s[0].a === A1);
  }
  {
    const s = mk();
    const r = rollbackPair(s, part('X'), part('Y'));
    ok('不在栈里 → found=false，栈一根不动', !r.found && r.removed.length === 0 && s.length === 3);
  }
  {
    const s = mk();
    ok('rollbackTo(-1) 被拒绝（不许拿 -1 把栈清空当成功）', rollbackTo(s, -1).ok === false && s.length === 3);
    ok('rollbackTo(1.5) 被拒绝', rollbackTo(s, 1.5).ok === false && s.length === 3);
    const r = rollbackTo(s, 3);
    ok('rollbackTo(等于长度) → ok 但什么都没弹', r.ok && r.removed.length === 0 && s.length === 3);
    const r2 = rollbackTo(s, 0);
    ok('rollbackTo(0) → 全弹，removed 3 条', r2.ok && r2.removed.length === 3 && s.length === 0);
  }
  ok('空栈 rollbackTo(0) 不炸', (() => { const s = []; return rollbackTo(s, 0).removed.length === 0; })());

  /* recordsTouching 包含 extras —— 这是 v2.19 补的：把「一起让位」的件拿去切割时，
     旧记录必须一起清掉，否则导出会把切之前的旧件也带出去 */
  {
    const X = part('X'), Y = part('Y'), Z = part('Z'), W = part('W');
    const s = [joint(X, Y), joint(Z, W, null, null, { extras: [{ part: X, oldGeo: null }] })];
    const hit = recordsTouching(s, X);
    ok('★ 碰过这个零件（A 位 + 让位位）的两组都算命中', hit.length === 2);
    ok('命中下标是降序（调用方照这个顺序 splice 才不跳位）', hit[0] > hit[1]);
    ok('没碰过的零件 → 空', recordsTouching(s, part('nobody')).length === 0);
    ok('mesh 为 null → 空（不误清全部历史）', recordsTouching(s, null).length === 0);
  }
}

console.log('\n[4] 汇总：根数 / 上次布点 / 改过的零件');
{
  const s = [
    joint('A', 'B', null, null, { positions: [1, 2, 3] }),
    joint('B', 'C', null, null, { positions: [4, 5] }),
  ];
  ok('totalPegs 累加所有组', totalPegs(s) === 5);
  ok('totalPegs 空栈 → 0', totalPegs([]) === 0 && totalPegs(null) === 0);
  ok('lastPositions 取最后一组', lastPositions(s).length === 2);
  ok('lastPositions 返回的是记录里那个数组本身（历史行为：共享引用）',
    lastPositions(s) === s[1].positions);
  ok('lastPositions 空栈 → 空数组（不能返回 undefined，外面直接 .length）',
    Array.isArray(lastPositions([])) && lastPositions([]).length === 0);
  ok('extraCount 没 extras → 0，有则数个数',
    extraCount(s[0]) === 0 && extraCount({ extras: [{}, {}] }) === 2 && extraCount(null) === 0);

  const parts = changedParts(s);
  ok('changedParts 去重（B 出现在两组只算一次）', parts.length === 3 && parts.join(',').split(',').length === 3);
  ok('changedParts 带上让位件', (() => {
    const C = part('C');
    const t = changedParts([joint('A', 'B', null, null, { extras: [{ part: C, oldGeo: null }] })]);
    return t.includes(C);
  })());
  ok('changedParts 空栈 → 空数组', changedParts([]).length === 0);
}

console.log('\n[5] 导出范围：只带整对都在范围里的销钉');
{
  const A = part('A'), B = part('B'), C = part('C');
  const d1 = { userData: { pair: [A, B] } };
  const d2 = { userData: { pair: [B, C] } };
  const d3 = { userData: {} };                       // 没有 pair（旧数据 / 手放的）
  const dowels = [d1, d2, d3];

  const all = [A, B, C];
  ok('全量导出（范围就是全部零件本身）→ 全部带出，含没有 pair 的老销钉',
    dowelsFor(dowels, all, all).length === 3);
  ok('全量导出返回副本（外面排序不会打乱 state.dowels）',
    dowelsFor(dowels, all, all) !== dowels);
  ok('★ 范围是「改过的零件」（一个新数组）→ 没有 pair 的销钉不带（归不到哪一对上）',
    (() => { const r = dowelsFor(dowels, [...all], all); return r.length === 2 && !r.includes(d3); })());
  ok('★ 只导出 A、B → 只带 d1（d2 的另一头 C 不在范围里，带出去就是根没孔的钉）',
    (() => { const r = dowelsFor(dowels, [A, B], [A, B, C]); return r.length === 1 && r[0] === d1; })());
  ok('只导出 A → 一根都不带', dowelsFor(dowels, [A], [A, B, C]).length === 0);
  ok('没有 pair 的销钉只在全量导出处出现', dowelsFor(dowels, [A, B], [A, B, C]).every(d => d !== d3));
  ok('空清单不炸', dowelsFor(null, [A], [A, B]).length === 0);
}

console.log('\n[6] 换模型要释放的快照：extras 也算');
{
  const g1 = G('a'), g2 = G('b'), g3 = G('c');
  const s = [
    joint(null, null, g1, g2, { extras: [{ part: {}, oldGeo: g3 }] }),
    joint(null, null, g2, g1, { extras: [{ part: {}, oldGeo: g3 }] }),   // 刻意重复引用
  ];
  const list = snapshotGeometries(s);
  ok('★ 三份不重复的快照 → 正好 3 个（oldA/oldB/extras 混着引用也只算一次）', list.length === 3,
    list.map(g => g.id).join(','));
  ok('去重后仍是同一批对象', list.includes(g1) && list.includes(g2) && list.includes(g3));
  ok('空历史 / 缺字段不炸', snapshotGeometries([]).length === 0 &&
    snapshotGeometries([{ }]).length === 0 && snapshotGeometries(null).length === 0);
  ok('只在 extras 里的快照也算（v2.19 之前 clearModel 漏放的正是这一份）', (() => {
    const only = G('only-extra');
    const r = snapshotGeometries([joint(null, null, null, null, { extras: [{ part: {}, oldGeo: only }] })]);
    return r.length === 1 && r[0] === only;
  })());
}

console.log('\n[7] 历史列表模板：转义与「＋N 件让位」');
{
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const html = historyRowsHTML([
    joint({ name: '主体' }, { name: '盖子' }, null, null, { positions: [1, 2] }),
    joint({ name: '<script>' }, { name: 'B&B' }, null, null,
      { positions: [1], extras: [{ part: {}, oldGeo: null }, { part: {}, oldGeo: null }] }),
  ], esc);
  ok('中文名原样保留', html.includes('主体') && html.includes('盖子'));
  ok('★ 恶意名被转义（历史行以前直接拼进 innerHTML）',
    html.includes('&lt;script&gt;') && !html.includes('<script>'));
  ok('& 也转义', html.includes('B&amp;B'));
  ok('序号从 1 开始', html.includes('1. 主体') && html.includes('2. '));
  ok('每组根数', html.includes('<b>2 根</b>') && html.includes('<b>1 根</b>'));
  ok('让位件数只在有 extras 时出现', (html.match(/＋2 件让位/g) || []).length === 1);
  ok('没传 esc 也不炸（兜底成不转义）', historyRowsHTML([joint({ name: 'A' }, { name: 'B' })], null).includes('A'));
  ok('a/b 为 null 也不炸', (() => {
    try { historyRowsHTML([{ positions: [] }], esc); return true; } catch (e) { return false; }
  })());
}

console.log('\n[8] 模块纯净 + main.js 确实搬走了');
{
  const read = (p) => fs.readFileSync(path.join(HERE, p), 'utf8');
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const mod = strip(read('src/workflow/joints.js'));
  const main = read('src/main.js');

  ok('★ joints.js 里零 dispose（决策与释放分离：模块手上没有这个方法可调）', !/\.dispose\s*\(/.test(mod));
  ok('joints.js 不 import 任何东西（不引 three、不引 geom）', !/^\s*import\s/m.test(mod));
  ok('joints.js 不碰 DOM / state',
    !/\$\(|\bdocument\b|\bwindow\b|\bstate\./.test(mod) && !/\bTHREE\b/.test(mod));

  ok('main.js 的 restoreGroup 改成执行 planRestore 的计划',
    /function restoreGroup\(h\)[\s\S]{0,400}planRestore\(h\)/.test(main));
  ok('★ main.js 不再自己拼身份条件（旧写法 curA !== h.oldA 已不存在）',
    !/curA !== h\.oldA/.test(main) && !/cur !== e\.oldGeo/.test(main));
  ok('main.js 里没有裸释放快照（h.oldA.dispose 已不存在）', !/h\.oldA\.dispose/.test(main));
  ok('main.js 用上 recordsTouching（切割 / 撤切割两处都换掉了手写反向 for）',
    (main.match(/recordsTouching\(/g) || []).length >= 2);
  ok('main.js 不再手抄「上一条记录的 positions」',
    !/state\.lastPegs = state\.history\.length \?/.test(main));
  ok('main.js 的 push 统一走 makeJoint', /const vj = makeJoint\(/.test(main) && /state\.history\.push\(vj\)/.test(main) &&
    !/state\.history\.push\(\{/.test(main));
  ok('死代码 extraCount 已删除（模板搬进模块后没人调了）', !/function extraCount/.test(main));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
