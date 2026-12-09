/* v2.26 阶段 6 第三刀：项目会话（workflow/session.js）的回归
 *
 * 重点不是「能不能存」，是**恢复时有没有装作算过**：
 * 会话里只有参数，几何要重放；如果恢复出来的关节带着「就绪」徽章，
 * 用户会直接导出、不试装，出了问题也查不到。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SESSION_VERSION, SESSION_KEY, MAX_JOINTS, MAX_CHARS,
  jointEntryOf, snapshotSession, validateSession, parseSession, sessionFits, restoreJoints,
} from './src/workflow/session.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? '  → ' + extra : ''}`); }
};
const throws = (fn, re) => { try { fn(); return false; } catch (e) { return re ? re.test(e.message) : true; } };

const J = (id, a, b, pegs = 2, more = {}) => ({
  id, a: { name: a }, b: { name: b }, positions: Array.from({ length: pegs }, (_, i) => ({ x: i, y: 0, z: 0 })),
  status: 'ok', issues: [], params: { size: 2, depth: 4, axis: { x: 0, y: 0, z: 1 } },
  placeMode: 'auto', createdAt: 1, disabled: false, ...more,
});

console.log('\n[1] 一条记录 → 会话条目：只留能重放的东西');
{
  const h = J('J2', 'arm_red', 'body_dark', 3);
  const e = jointEntryOf(h, 'J1');
  ok('id / 件名 / 销钉数 / 参数都在', e.id === 'J2' && e.aName === 'arm_red' &&
    e.bName === 'body_dark' && e.pegs === 3 && e.params.size === 2);
  ok('Vector3 参数转成数组（JSON 里存不了 three 对象）', Array.isArray(e.params.axis) && e.params.axis.join(',') === '0,0,1');
  ok('位置转成 [x,y,z] 数组', Array.isArray(e.positions[0]) && e.positions[0].length === 3);
  ok('网格引用不进会话', !('a' in e) && !('oldA' in e) && !('dowels' in e));
  const e2 = jointEntryOf({ id: '', aName: 'x', bName: 'y', pegs: 1, status: 'stale' }, 'J7');
  ok('没有几何的恢复条目也能再存一次', e2.aName === 'x' && e2.pegs === 1);
  ok('没有 id 时用兜底序号', jointEntryOf({ aName: 'x', bName: 'y', pegs: 0 }, 'J7').id === 'J7');
}

console.log('\n[2] 快照 / 版本');
{
  const s = snapshotSession({ srcName: 'colored_pair.3mf', joints: [J('J1', 'a', 'b'), J('J2', 'a', 'c')], savedAt: 123 });
  ok('版本号写死 1（以后迁移靠它认）', s.version === SESSION_VERSION && s.version === 1);
  ok('文件名与保存时间带上（换模型时不乱恢复）', s.srcName === 'colored_pair.3mf' && s.savedAt === 123);
  ok('条数 = 关节数', s.joints.length === 2);
  ok('joints 有上限（防止有人往会话里塞一万条）', snapshotSession({ joints: new Array(MAX_JOINTS + 5).fill(J('J1', 'a', 'b')) }).joints.length === MAX_JOINTS);
  ok('JSON 往返不丢东西', (() => {
    const back = parseSession(JSON.stringify(s));
    return back.joints[1].aName === 'a' && back.joints[1].bName === 'c' && back.joints[0].params.size === 2;
  })());
}

console.log('\n[3] 校验：坏数据一律拒收，且说人话');
{
  ok('明显不是会话 → 拒', throws(() => validateSession(null), /不是对象/));
  ok('版本不对 → 明确说版本（不静默按老格式读）', throws(() => validateSession({ version: 99, joints: [] }), /版本/));
  ok('没有关节列表 → 拒', throws(() => validateSession({ version: 1 }), /没有关节列表/));
  ok('超过上限 → 拒（不像本工具存的）', throws(() => validateSession({ version: 1, joints: new Array(MAX_JOINTS + 1).fill({ aName: 'a', bName: 'b', pegs: 1 }) }), /关节太多/));
  ok('缺 A 件名 → 指出第几条', throws(() => validateSession({ version: 1, joints: [{ bName: 'b', pegs: 1 }] }), /第 1 条.*A 件名/));
  ok('缺 B 件名 → 拒', throws(() => validateSession({ version: 1, joints: [{ aName: 'a', pegs: 1 }] }), /B 件名/));
  ok('销钉数不是整数 → 拒', throws(() => validateSession({ version: 1, joints: [{ aName: 'a', bName: 'b', pegs: 1.5 }] }), /销钉数/));
  ok('销钉数离谱 → 拒', throws(() => validateSession({ version: 1, joints: [{ aName: 'a', bName: 'b', pegs: 9999 }] }), /销钉数/));
  ok('位置格式坏了 → 拒', throws(() => validateSession({ version: 1, joints: [{ aName: 'a', bName: 'b', pegs: 1, positions: [[1, 2]] }] }), /位置格式/));
  ok('坏 JSON → 说「不是合法 JSON」', throws(() => parseSession('{oops'), /合法 JSON/));
  ok('合法会话通过校验（不误杀）', (() => {
    try { validateSession({ version: 1, joints: [{ aName: 'a', bName: 'b', pegs: 1 }] }); return true; } catch (e) { return false; }
  })());
}

console.log('\n[4] 大小上限');
{
  ok('小会话放得下', sessionFits(JSON.stringify(snapshotSession({ srcName: 'x', joints: [J('J1', 'a', 'b', 4)] }))));
  ok('超过 512 KB → 放不下（写进 localStorage 会失败或挤掉别人的数据）',
    !sessionFits('x'.repeat(MAX_CHARS + 1)));
  ok('空文本不算放得下', !sessionFits(''));
  ok('键名固定（升级时能找回旧会话）', SESSION_KEY === 'dowel.session.v1');
}

console.log('\n[5] 恢复：一律「待重算」，缺件要说出来');
{
  const s = snapshotSession({ srcName: 'p.3mf', joints: [J('J1', 'a', 'b', 2), J('J2', 'a', 'c', 3)] });
  const r = restoreJoints(s, ['a', 'b', 'c']);
  ok('两条都恢复', r.joints.length === 2);
  ok('★ 哪怕存的是「就绪」，恢复出来也只能是待重算', r.joints.every(j => j.status === 'stale'));
  ok('每条都带一句原因（不说原因就会被当成算过了）', r.joints.every(j => j.issues[0].includes('还没跑过')));
  ok('没有缺件就不报 missing', r.missing.length === 0);

  const r2 = restoreJoints(s, ['a', 'b']);
  ok('缺 B 件的条目标记为 missing（不装进清单）', r2.joints[1].missing === true && r2.joints[0].missing === false);
  ok('缺的件名报出来（告诉用户缺哪个）', r2.missing.includes('c'), JSON.stringify(r2.missing));
  ok('参数原样带回来（重算要用它）', r2.joints[0].params.size === 2);
}

console.log('\n[6] 界面接线（静态）');
{
  const main = fs.readFileSync(path.join(HERE, 'src/main.js'), 'utf8');
  const html = fs.readFileSync(path.join(HERE, 'index.html'), 'utf8');
  ok('main.js 用上会话模块（存 / 读 / 校验 / 恢复）',
    /snapshotSession\(/.test(main) && /parseSession\(/.test(main) && /restoreJoints\(/.test(main));
  ok('导入模型后自动接上次（autoRestoreSession 在载入流程里）', /autoRestoreSession\(\)/.test(main));
  ok('保存/恢复/清空三个按钮都在', /btnJointSave/.test(html) && /btnJointRestore/.test(html) && /btnJointClear/.test(html));
  ok('恢复出来的关节有「重算」入口（不会只能干看）', /data-act="regen"/.test(main) && /regenerateStale\(/.test(main));
  ok('导出抽屉里有汇总块', /id="drawerSummary"/.test(html) && /renderDrawerSummary\(/.test(main));
  ok('汇总里会提醒未校验/装不进', /还没验过或装不进/.test(main));
  ok('存不下时说明大小（不假装存成功了）', /超过 .*KB 上限/.test(main));
}

console.log(`\n${fail ? 'FAIL' : 'PASS'}  ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
