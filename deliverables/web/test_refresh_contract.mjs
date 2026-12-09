/* 刷新契约测试（v2.16 阶段 4 第三刀前置）
 *
 * 测两件事：
 *   [1] workflow/refresh.js 的行为 —— 去重、按契约顺序、错误隔离、重入。
 *   [2] main.js 真的在用它，而且旧的手抄序列没偷偷回来。
 *
 * 纯 Node，不需要浏览器、不需要 three。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRefresher, REFRESH_ORDER } from './src/workflow/refresh.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAIN = path.join(HERE, 'src', 'main.js');
const SRC = fs.readFileSync(MAIN, 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? '  → ' + extra : ''}`); }
};
const throws = (fn, re) => {
  try { fn(); return false; } catch (e) { return re ? re.test(e.message) : true; }
};
const silentConsole = { error() {} };
const noop = () => {};

console.log('\n[1] 契约清单：顺序是唯一的，不能有重名');
{
  ok('REFRESH_ORDER 被冻结', Object.isFrozen(REFRESH_ORDER));
  ok('刷新项不重名', new Set(REFRESH_ORDER).size === REFRESH_ORDER.length);
  ok(`刷新项数量 = 12（现 ${REFRESH_ORDER.length}）`, REFRESH_ORDER.length === 12);
  ok('顺序上 colors 在 parts 之前（先上色再画列表）',
    REFRESH_ORDER.indexOf('colors') < REFRESH_ORDER.indexOf('parts'));
  ok('顺序上 multiFit 在 stats 之前（数字要读得到最新的多件选择）',
    REFRESH_ORDER.indexOf('multiFit') < REFRESH_ORDER.indexOf('stats'));
  ok('顺序上 stats 在 history 之前', REFRESH_ORDER.indexOf('stats') < REFRESH_ORDER.indexOf('history'));
}

console.log('\n[2] mark / flush：标脏、去重、按契约顺序刷');
{
  const ran = [];
  const h = {};
  for (const n of REFRESH_ORDER) h[n] = () => ran.push(n);
  const r = createRefresher(h);

  ok('mark 单个名字返回新增项', JSON.stringify(r.mark('stats')) === '["stats"]');
  ok('重复 mark 不再算新增', r.mark('stats').length === 0);
  ok('pending 只含一项', r.pending().length === 1 && r.dirty === true);

  r.mark(['stepButtons', 'colors', 'parts']);
  ok('pending 已经按契约顺序排好，与 mark 顺序无关',
    JSON.stringify(r.pending()) === JSON.stringify(['colors', 'parts', 'stats', 'stepButtons']),
    JSON.stringify(r.pending()));

  const res = r.flush();
  ok('flush 按契约顺序执行',
    JSON.stringify(res.ran) === JSON.stringify(['colors', 'parts', 'stats', 'stepButtons']),
    JSON.stringify(res.ran));
  ok('每个刷新项只跑一次', ran.length === 4 && new Set(ran).size === 4);
  ok('flush 后队列清空', r.pending().length === 0 && r.dirty === false);
  ok('再 flush 什么也不跑', r.flush().ran.length === 0);
  ok('stats 记账对得上', r.stats.flushes === 2 && r.stats.runs === 4 && r.stats.errors === 0);
}

console.log('\n[3] 拼错就炸，不许静默失败');
{
  const r = createRefresher({ colors: noop });
  ok('mark 一个不存在的刷新项 → 抛错且带出名字',
    throws(() => r.mark('color'), /color/));
  ok('mark 一个没接函数的项 → 抛错（不许标了脏却什么都不做）',
    throws(() => r.mark('stats'), /stats/));
  ok('createRefresher 给了契约外的键 → 抛错',
    throws(() => createRefresher({ colour: noop }), /colour/));
  ok('describe() 能看出哪些没接线',
    createRefresher({ colors: noop }).describe().unwired.includes('stats'));
}

console.log('\n[4] 一项报错不能拖垮其它项');
{
  const ran = [];
  const r = createRefresher({
    colors: () => { throw new Error('配色炸了'); },
    parts: () => ran.push('parts'),
    stats: () => { throw new Error('数字炸了'); },
    history: () => ran.push('history'),
  });
  const oldErr = console.error;
  console.error = silentConsole.error;
  r.mark(['history', 'colors', 'stats', 'parts']);
  const res = r.flush();
  console.error = oldErr;

  ok('出错的项被收集起来，且带着名字',
    res.errors.length === 2 && res.errors[0].name === 'colors' && res.errors[1].name === 'stats');
  ok('出错项之后的项照样刷（parts / history 都跑了）',
    ran.includes('parts') && ran.includes('history'));
  ok('默认不抛，交给调用方决定', true);
  ok('throwOnError=true 时把第一个错误抛出来', throws(() => {
    const r2 = createRefresher({ colors: () => { throw new Error('x'); } }, { throwOnError: true });
    const o = console.error; console.error = silentConsole.error;
    try { r2.mark('colors'); r2.flush(); } finally { console.error = o; }
  }, /x/));
  ok('统计里记下了错误次数', r.stats.errors === 2);
}

console.log('\n[5] 刷新过程中再标脏 / 再 flush');
{
  const order = [];
  let r;
  r = createRefresher({
    colors: () => { order.push('colors'); r.mark('stats'); },   // 刷的时候标了新脏
    stats: () => order.push('stats'),
  });
  r.mark('colors');
  const res = r.flush();
  ok('第一次 flush 只跑了 colors（新标脏的留给下一轮）',
    JSON.stringify(res.ran) === '["colors"]' && JSON.stringify(order) === '["colors"]');
  ok('新标脏的还在队列里', JSON.stringify(r.pending()) === '["stats"]');
  r.flush();
  ok('下一轮把它刷掉', JSON.stringify(order) === '["colors","stats"]');

  // 重入：handler 里直接调 flush 不能递归
  let depth = 0;
  const r2 = createRefresher({
    colors: () => { depth++; const n = r2.flush(); if (!n.nested) throw new Error('应该被标记为 nested'); },
  });
  r2.mark('colors');
  r2.flush();
  ok('handler 里再 flush 直接返回 nested:true，不递归', depth === 1);
}

console.log('\n[6] main.js 真的接上了（不是写个模块摆着）');
{
  const block = /const refresh = createRefresher\(\{([\s\S]*?)\}\);/.exec(SRC);
  ok('main.js 里有 createRefresher 接线块', !!block);
  const wired = block ? [...block[1].matchAll(/(\w+)\s*:/g)].map(m => m[1]) : [];
  ok('12 个刷新项全部接线',
    wired.length === REFRESH_ORDER.length && REFRESH_ORDER.every(n => wired.includes(n)),
    `wired=${wired.join(',')}`);
  ok('接线键名全在契约里（没有自造名字）', wired.every(n => REFRESH_ORDER.includes(n)));

  const fnName = (n) => {
    const m = new RegExp(`${n}\\s*:\\s*([A-Za-z_$][\\w$]*)`).exec(block[1]);
    return m ? m[1] : null;
  };
  const missing = wired.filter(n => {
    const fn = fnName(n);
    return !fn || !new RegExp(`function\\s+${fn}\\s*\\(`).test(SRC);
  });
  ok('每一个接线都指向 main.js 里真实存在的函数', missing.length === 0, missing.join(','));

  ok(`main.js 里至少有 4 处走 mark+flush（现 ${(SRC.match(/refresh\.mark\(/g) || []).length} 处）`,
    (SRC.match(/refresh\.mark\(/g) || []).length >= 4);
  ok('没有「mark 了但忘了 flush」的地方（mark 与 flush 数量匹配）',
    (SRC.match(/refresh\.flush\(\)/g) || []).length >= (SRC.match(/refresh\.mark\(/g) || []).length);
}

console.log('\n[7] 旧的手抄刷新序列不许回来');
{
  // 曾经手抄 4 遍的三种组合
  const patterns = [
    [/updateColors\(\);\s*\n\s*renderParts\(\);/, 'updateColors → renderParts 连写'],
    [/renderParts\(\);\s*\n\s*updateStats\(\);/, 'renderParts → updateStats 连写'],
    [/updateColors\(\);\s*\n\s*renderParts\(\);\s*\n\s*updateStats\(\);/s, '三连 updateColors → renderParts → updateStats'],
    [/updateStats\(\);\s*\n\s*updateHistoryUI\(\);/, 'updateStats → updateHistoryUI 连写'],
  ];
  for (const [re, name] of patterns) ok(`main.js 里没有「${name}」`, !re.test(SRC));
}

console.log('\n[8] refresh.js 保持纯净（不读 state、不碰 DOM、不引 three）');
{
  const src = fs.readFileSync(path.join(HERE, 'src', 'workflow', 'refresh.js'), 'utf8');
  // 只看代码，不看注释 —— 注释里提到 state 是在解释「为什么不用它」
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  ok('代码里没有 state.', !/\bstate\./.test(code));
  ok('没有 jQuery 式选择器 $(', !/\$\(/.test(code));
  ok('没有 document / window', !/\bdocument\b|\bwindow\b/.test(code));
  ok('没有 import three', !/from\s+['"]three/.test(code));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

