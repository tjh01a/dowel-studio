/* v2.24 阶段 6 第一刀：关节清单（workflow/joint_list.js）的回归
 *
 * 这里测的是「话有没有说对」：状态是怎么判的、汇总算不算禁用、排序会不会动到撤销栈。
 * 判错一次的实际代价是：用户看见「就绪」导出一个装不进去的件，
 * 或者禁用了一组、导出的包里却还带着它的销钉。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  JOINT_STATUS_TEXT, OVERLAP_TOL, nextJointId, statusFromResult, stampJoint,
  jointRow, jointRows, sortRows, jointSummary, summaryLine, toggleDisabled, plainParams,
} from './src/workflow/joint_list.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? '  → ' + extra : ''}`); }
};

const H = (id, a, b, pegs = 1, more = {}) => ({
  id, a: { name: a }, b: { name: b }, positions: Array.from({ length: pegs }, () => 1),
  status: 'ok', issues: [], disabled: false, extras: [], createdAt: 1, ...more,
});

console.log('\n[1] 稳定 ID：删过的不复用');
{
  ok('空栈 → J1', nextJointId([]) === 'J1');
  ok('J1 → J2', nextJointId([H('J1', 'a', 'b')]) === 'J2');
  ok('跳号（J1、J4）→ J5，不回头补 J2', nextJointId([H('J1', 'a', 'b'), H('J4', 'a', 'b')]) === 'J5');
  ok('没有 id 的旧记录不会算成 J1 撞号', nextJointId([H('', 'a', 'b'), H('J2', 'a', 'b')]) === 'J3');
  ok('乱写的 id 被忽略，不会算出 NaN', nextJointId([H('joint-x', 'a', 'b')]) === 'J1');
}

console.log('\n[2] 状态只从复核结果读，不猜');
{
  const good = statusFromResult({ verify: { assemble: 'pass', overlapAfter: 0 }, assemble: { status: 'pass' } });
  ok('装配通过 + 无残留互嵌 → 就绪', good.status === 'ok' && good.issues.length === 0);

  const blocked = statusFromResult({
    verify: { assemble: 'blocked', overlapAfter: 3.2 },
    assemble: { status: 'blocked', reason: '7 个点直线走不通（最近被挡在 2.10 mm 处）' },
  });
  ok('装配被挡 → 装不进', blocked.status === 'blocked');
  ok('装不进要带出几何给的原因（不能只说「失败」）',
    blocked.issues.some(t => t.includes('直线走不通')), JSON.stringify(blocked.issues));
  ok('装不进且还互嵌 → 两条都说', blocked.issues.length === 2);

  const ov = statusFromResult({ verify: { assemble: 'pass', overlapAfter: OVERLAP_TOL + 1 } });
  ok('削完还剩互嵌 → 待校验（不能报就绪）', ov.status === 'warn' && ov.issues[0].includes('互插'), JSON.stringify(ov));

  const none = statusFromResult({ verify: { overlapAfter: 0, assemble: null } });
  ok('没做装配检查 → 待校验，并说明原因', none.status === 'warn' &&
    none.issues[0].includes('没做直线装配检查'), JSON.stringify(none));

  const unk = statusFromResult({ verify: { assemble: 'unknown' }, assemble: { status: 'unknown', reason: '对面那件的网格读不出来' } });
  ok('检查没算成 → 待校验，不冒充通过', unk.status === 'warn' && unk.issues[0].includes('没算成'));

  const empty = statusFromResult(null);
  ok('没有结果 → 待校验（不崩、不说就绪）', empty.status === 'warn' && empty.issues.length === 1);
  ok('状态文案表四个都有人话', ['ok', 'warn', 'blocked', 'stale'].every(k => !!JOINT_STATUS_TEXT[k]));
}

console.log('\n[3] 行数据：只取名字，不留几何引用');
{
  const geoA = { dispose() {} };
  const h = H('J2', 'arm_red', 'body_dark', 3, { a: { name: 'arm_red', geometry: geoA }, status: 'blocked', issues: ['被挡住'] });
  const r = jointRow(h, 1);
  ok('行里有 id / 两个件名 / 销钉数', r.id === 'J2' && r.aName === 'arm_red' && r.bName === 'body_dark' && r.pegs === 3);
  ok('状态翻译成人话', r.status === 'blocked' && r.statusText === '装不进');
  ok('警告带出来', r.issues.length === 1 && r.issues[0] === '被挡住');
  ok('行里没有几何对象（免得表格把人钉在显存里）',
    !Object.values(r).some(v => v && typeof v === 'object' && v !== null && 'dispose' in v));
  const odd = jointRow({ a: null, b: null, positions: null, status: 'weird' }, 0);
  ok('缺字段 / 未知状态 → 兜底成待校验，不抛错', odd.status === 'warn' && odd.aName === '?' && odd.pegs === 0);
  ok('jointRows 条数 = history 条数', jointRows([h, h]).length === 2);
}

console.log('\n[4] 汇总：禁用的一律不算');
{
  const hist = [
    H('J1', 'a', 'b', 2, { status: 'ok' }),
    H('J2', 'a', 'c', 3, { status: 'warn', issues: ['削完还互插 2.0 mm³'] }),
    H('J3', 'b', 'c', 4, { status: 'blocked', issues: ['被挡住'], disabled: true }),
  ];
  const s = jointSummary(hist);
  ok('总数 3 / 未禁用 2 / 禁用 1', s.total === 3 && s.active === 2 && s.disabled === 1);
  ok('销钉只数未禁用的（2+3=5，不含禁用的 4 根）', s.pegs === 5, String(s.pegs));
  ok('按状态分开数', s.ok === 1 && s.warn === 1 && s.blocked === 0);
  ok('禁用的警告不进导出汇总', !s.issues.some(i => i.id === 'J3'), JSON.stringify(s.issues));
  ok('待校验的警告要进汇总', s.issues.some(i => i.id === 'J2' && i.text.includes('互插')));

  const line = summaryLine(s);
  ok('一句话说得清：几个关节 / 各自状态 / 几根 / 几个禁用',
    line.includes('2 个关节') && line.includes('1 就绪') && line.includes('1 待校验') &&
    line.includes('5 根') && line.includes('禁用 1'), line);
  ok('空清单也有话', summaryLine(jointSummary([])) === '还没有关节');
  const noIssue = jointSummary([H('J1', 'a', 'b', 1, { status: 'stale', issues: [] })]);
  ok('待重算但没写原因 → 汇总里补一句「没有装配结论」', noIssue.issues.length === 1 &&
    noIssue.issues[0].text.includes('没有装配结论'));
}

console.log('\n[5] 排序只动显示，不动栈');
{
  const hist = [H('J1', 'z', 'b', 1), H('J2', 'a', 'y', 5), H('J3', 'm', 'c', 3)];
  const rows = jointRows(hist);
  const byId = sortRows(rows, 'id').map(r => r.id).join(',');
  const byName = sortRows(rows, 'name').map(r => r.id).join(',');
  const byPegs = sortRows(rows, 'pegs').map(r => r.id).join(',');
  ok('按创建：J1,J2,J3', byId === 'J1,J2,J3');
  ok('按零件名：a↔y 排第一', byName === 'J2,J3,J1', byName);
  ok('按销钉数：5,3,1', byPegs === 'J2,J3,J1', byPegs);
  ok('排序不改原数组（栈的顺序必须原样）', rows.map(r => r.id).join(',') === 'J1,J2,J3');
  ok('未知排序方式 → 回到创建顺序', sortRows(rows, '???').map(r => r.id).join(',') === 'J1,J2,J3');
}

console.log('\n[6] 禁用 / 参数转纯数据');
{
  const h = H('J1', 'a', 'b');
  ok('禁用 → true', toggleDisabled(h) === true && h.disabled === true);
  ok('再点 → 回来', toggleDisabled(h) === false && h.disabled === false);

  const p = plainParams({
    size: 2, depth: 4, style: 'frustum', clearInterference: true, count: 2,
    axis: { x: 1, y: 2, z: 3 }, positions: [{ x: 1, y: 1, z: 1 }, { x: 2, y: 2, z: 2 }],
    extras: [{ name: 'mesh', geometry: {} }], cb: () => 1,
  });
  ok('数字/字符串/布尔原样保留', p.size === 2 && p.style === 'frustum' && p.clearInterference === true);
  ok('Vector3 → 数组（会话里存不了 three 对象）', Array.isArray(p.axis) && p.axis.join(',') === '1,2,3');
  ok('位置数组逐项转数组', Array.isArray(p.positions) && Array.isArray(p.positions[1]) && p.positions[1][2] === 2);
  ok('函数与网格被丢掉（还原不了的不写进会话）', !('cb' in p) && !('extras' in p));
  ok('null 参数不炸', plainParams(null) === null);
}

console.log('\n[7] 元数据补写：幂等，不覆盖已有结论');
{
  const h = H('J1', 'a', 'b');
  stampJoint(h, { id: 'J9', status: 'blocked', issues: ['x'], createdAt: 5 });
  ok('已有 id/状态不覆盖', h.id === 'J1' && h.status === 'ok');
  ok('缺的字段补上（issues 是副本），已有的 createdAt 不动', h.issues.length === 0 && h.createdAt === 1);
  const e = {};
  stampJoint(e, { id: 'J3', status: 'warn', issues: ['a'], createdAt: 7 });
  ok('空记录一次补全', e.id === 'J3' && e.status === 'warn' && e.issues[0] === 'a' && e.disabled === false);
  e.issues.push('b');
  ok('issues 不与传进来的数组共享', e.issues.length === 2);
}

console.log('\n[8] 界面接线（静态：别只写了模块没人用）');
{
  const main = fs.readFileSync(path.join(HERE, 'src/main.js'), 'utf8');
  const html = fs.readFileSync(path.join(HERE, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(HERE, 'style.css'), 'utf8');
  ok('main.js 从 joint_list.js 取清单能力', /from '\.\/workflow\/joint_list\.js'/.test(main));
  ok('生成后补 ID 与状态（stampJoint + statusFromResult 都真的调了）',
    /stampJoint\(/.test(main) && /statusFromResult\(/.test(main) && /nextJointId\(/.test(main));
  ok('清单卡与列表容器在 index.html 里', /id="jointCard"/.test(html) && /id="jointList"/.test(html));
  ok('三个动作按钮都在（载入 / 撤销 / 禁用）', /data-act="load"/.test(main) && /data-act="undo"/.test(main) && /data-act="toggle"/.test(main));
  ok('导出排除禁用关节（changedParts 过滤 disabled）', /filter\(h => !h\.disabled\)/.test(main));
  ok('样式：状态徽章四种都有，且带文字不只靠颜色', ['.j-badge.ok', '.j-badge.warn', '.j-badge.blocked', '.j-badge.stale'].every(s => css.includes(s)));
  ok('撤销非栈顶时会先说清会连带撤销（不静默删别人的组）', /会连带它之后的/.test(main));
}

console.log(`\n${fail ? 'FAIL' : 'PASS'}  ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
