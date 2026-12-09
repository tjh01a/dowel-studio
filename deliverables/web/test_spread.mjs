/* v2.25 阶段 6 第二刀：多位置自动布点（pins/spread.js）的回归
 *
 * 这里测的是「放不下的时候有没有说实话」：宁可少放几根并说清原因，
 * 也不能给一个间距只剩 0.8 mm、打进去两件都裂的方案。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dist3, minGapFor, spreadPick, roomLeft } from './src/pins/spread.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? '  → ' + extra : ''}`); }
};

/* 一条 80 mm 长的直线接口，每 2 mm 一个点（共 41 个），够放 3–4 根 */
const line = (n = 41, step = 2) => Array.from({ length: n }, (_, i) => ({ x: i * step, y: 0, z: 0 }));
const grid = (nx, ny, step = 5) => {
  const out = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) out.push({ x: i * step, y: j * step, z: 0 });
  return out;
};

console.log('\n[1] 最小间距：孔半径 + 两圈料 + 余量');
{
  ok('直径 3 → 3 + 1.2 + 0.4 = 4.6', Math.abs(minGapFor(3) - 4.6) < 1e-9, String(minGapFor(3)));
  ok('直径越大间距越大', minGapFor(4) > minGapFor(3));
  ok('壁厚变成 0 也不会掉到 0（至少留一点料）', minGapFor(3, 0) >= 3.8);
  ok('尺寸被压到异常小也不出负数', minGapFor(-5) > 0);
}

console.log('\n[2] 要几根给几根');
{
  const pts = line();
  const r = spreadPick(pts, { count: 3, minGap: 6 });
  ok('3 根都给了', r.indexes.length === 3, JSON.stringify(r));
  ok('没有原因 = 不用向用户解释', r.reason === '');
  const uniq = new Set(r.indexes);
  ok('不重复选同一个点', uniq.size === 3);
  ok('首根在中间附近（不贴边）', Math.abs(pts[r.indexes[0]].x - 40) <= 4, String(pts[r.indexes[0]].x));
  ok('任意两根都不小于最小间距', (() => {
    for (let i = 0; i < r.indexes.length; i++)
      for (let j = i + 1; j < r.indexes.length; j++)
        if (dist3(pts[r.indexes[i]], pts[r.indexes[j]]) < 6 - 1e-9) return false;
    return true;
  })(), JSON.stringify(r.indexes.map(i => pts[i].x)));
  ok('报出来的最小间距就是实际最小距离', (() => {
    let m = Infinity;
    for (let i = 0; i < r.indexes.length; i++)
      for (let j = i + 1; j < r.indexes.length; j++)
        m = Math.min(m, dist3(pts[r.indexes[i]], pts[r.indexes[j]]));
    return Math.abs(m - r.minDist) < 0.06;
  })(), `${r.minDist}`);
}

console.log('\n[3] 放不下就说原因（不硬凑）');
{
  const pts = line(6, 1);   // 只有 6 mm 长的一段
  const r = spreadPick(pts, { count: 4, minGap: 6 });
  ok('只给 1 根', r.indexes.length === 1, JSON.stringify(r));
  ok('原因里有「只够 1 根」和实际间距', /只够 1 根/.test(r.reason) && /mm/.test(r.reason), r.reason);
  ok('原因里带上了要求的最小间距', r.reason.includes('6.0'), r.reason);

  const close = spreadPick(line(2, 1), { count: 4, minGap: 6 });
  ok('候选点少于目标根数时仍检查最小间距', close.indexes.length === 1);

  const one = spreadPick([{ x: 0, y: 0, z: 0 }], { count: 3, minGap: 6 });
  ok('只有一个候选点：给 1 根并说明候选不够', one.indexes.length === 1 && /候选点只有 1 个/.test(one.reason), one.reason);

  const empty = spreadPick([], { count: 2, minGap: 6 });
  ok('没有候选点：0 根 + 原因（不抛错）', empty.indexes.length === 0 && /没有可用/.test(empty.reason));

  const bad = spreadPick([{ x: NaN, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }], { count: 2, minGap: 1 });
  ok('坐标坏掉的点被过滤（不会算出 NaN 方案）', bad.indexes.every(i => Number.isFinite(i)) && bad.indexes.length >= 1);
}

console.log('\n[4] 二维面：远离彼此，不排成一条线');
{
  const g = grid(5, 5, 5);   // 20×20 的点阵
  const r = spreadPick(g, { count: 4, minGap: 6 });
  ok('4 根都放下', r.indexes.length === 4, JSON.stringify(r));
  const xs = r.indexes.map(i => g[i].x), ys = r.indexes.map(i => g[i].y);
  ok('不是全都压在一条直线上（至少两个不同 y）', new Set(ys).size >= 2, JSON.stringify(ys));
  ok('也不是全在同一列', new Set(xs).size >= 2, JSON.stringify(xs));
}

console.log('\n[5] 锚点优先 / 房间余量');
{
  const pts = line();
  const r = spreadPick(pts, { count: 2, minGap: 6, start: { x: 2, y: 0, z: 0 } });
  ok('给了锚点就先落锚点（预览位置 = 结果位置）', pts[r.indexes[0]].x === 2, String(pts[r.indexes[0]].x));

  const small = spreadPick(pts, { count: 1, minGap: 6 });
  ok('只选一根时最小间距报 0（一根没有「间距」可言）', small.minDist === 0);
  ok('roomLeft：一根时 = 离它最远的距离（首根在中点，所以是 40）', Math.abs(roomLeft(pts, small.indexes) - 40) < 1e-6, String(roomLeft(pts, small.indexes)));
  ok('roomLeft 空选 → 0', roomLeft(pts, []) === 0);
}

console.log('\n[6] 界面接线（静态）');
{
  const main = fs.readFileSync(path.join(HERE, 'src/main.js'), 'utf8');
  const html = fs.readFileSync(path.join(HERE, 'index.html'), 'utf8');
  ok('index.html 有自动根数选择（1–4 根）', /id="autoCount"/.test(html) &&
    ['1', '2', '3', '4'].every(v => new RegExp(`<option value="${v}"`).test(html)));
  ok('默认仍是 1 根（老流程行为不变）', /<option value="1" selected>/.test(html));
  const geom = fs.readFileSync(path.join(HERE, 'src/geom.js'), 'utf8');
  const worker = fs.readFileSync(path.join(HERE, 'src/boolean/worker.js'), 'utf8');
  ok('按修整后的几何使用 spreadPick 与 minGapFor', /spreadPick\(/.test(geom) && /minGapFor\(/.test(geom));
  ok('界面将选择的根数交给后台线程', /params.count = autoCount\(\)/.test(main));
  ok('预览与生成调用同一加工入口', /generate\(parts\[0\], parts\[1\], info, params, true\)/.test(worker) &&
    /generate\(parts\[0\], parts\[1\], info, params\)/.test(worker));
  ok('幽灵销钉与圆环会释放（autoMeshes 在 clearAutoPreview 里 dispose）',
    /for \(const m of state\.autoMeshes\)/.test(main) && /m\.material\.dispose\(\)/.test(main));
  ok('手动模式把「自动根数」藏起来（手动是点几根算几根）', /autoCountRow/.test(main) && /mode !== 'auto'/.test(main));
}

console.log(`\n${fail ? 'FAIL' : 'PASS'}  ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
