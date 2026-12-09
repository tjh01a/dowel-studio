/* v2.27.1 默认让位方式 = 按需打通（静态守卫）
 *
 * 为什么要专门锁这一个默认值：贴形只削「在位重叠」，倒扣（球窝 / 箍 / 唇边）
 * 削完照样扣不进去——这正是用户当初「布尔做了但装不上」的那类问题。把默认从
 * 贴形改成按需打通，是让不会去翻高级选项的人也能拿到能装的结果；一旦有人
 * 手滑改回去，这个文件会当场失败，而不是等用户打出来才发现。
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(HERE, p), 'utf8');
const html = read('index.html');
const stateJs = read('src/workflow/state.js');
const mainJs = read('src/main.js');
const css = read('style.css');

let pass = 0, fail = 0;
const check = (n, c, x = '') => {
  if (c) { pass++; console.log('  ok  ' + n + (x ? '  (' + x + ')' : '')); }
  else { fail++; console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); }
};

console.log('\n默认让位方式 = 按需打通\n');

/* ---------- 界面默认选中 ---------- */
const wallBtn = html.match(/<button[^>]*data-carve="wall"[^>]*>/);
const shapeBtn = html.match(/<button[^>]*data-carve="shape"[^>]*>/);
check('「按需打通」按钮在界面上是默认选中（class="on"）',
  !!wallBtn && /class="[^"]*\bon\b/.test(wallBtn[0]), wallBtn ? wallBtn[0].slice(0, 70) : '找不到按钮');
check('「贴形」按钮不再是默认选中',
  !!shapeBtn && !/class="[^"]*\bon\b/.test(shapeBtn[0]), shapeBtn ? shapeBtn[0].slice(0, 70) : '找不到按钮');
check('默认就能看到让位深度 / 插入方向面板（wallPanel 不带 hidden）',
  /<div id="wallPanel">/.test(html));

/* ---------- 状态默认 ---------- */
check('state 默认 carveMode = wall',
  /carveMode:\s*'wall'/.test(stateJs),
  (stateJs.match(/carveMode:\s*'[a-z]+'/) || [''])[0]);
check('state 里不再把贴形写成默认', !/carveMode:\s*'shape'/.test(stateJs));

/* ---------- 兜底默认（载入旧关节时） ---------- */
check('载入关节时缺字段的兜底也是 wall',
  /carveMode:\s*r\.carveMode\s*\|\|\s*'wall'/.test(mainJs));

/* ---------- 结论要在布点时就看得见 ---------- */
check('画布顶部信息条留了装配结论的位置（#hudFit）', html.includes('id="hudFit"') || mainJs.includes('id="hudFit"'));
check('结论有「能直线扣进去 / 有倒扣」两个方向的说法',
  /能直线扣进去/.test(mainJs) && /有倒扣/.test(mainJs));
check('切回贴形会提示「装不进要回来按需打通」',
  /贴形只削重叠那层/.test(mainJs));
check('提示条有 warn 样式（不是静默文本）', /\.toast\.warn/.test(css));

console.log(`\n${fail ? 'FAIL' : 'PASS'}  ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
