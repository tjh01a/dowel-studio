/* v2.14 阶段 4：抽出来的纯函数层单测（不依赖浏览器 / 不依赖 UI 状态）
   覆盖 core/colors.js、core/text.js、io/download.js 三块的契约。
   用法：node test_core_units.mjs */
import { COL_A, COL_A_EM, COL_B, COL_B_EM, COL_CUT, CSS_SEM } from './src/core/colors.js';
import { exportStem, safeName, fmtTris } from './src/core/text.js';
import { saveBlob } from './src/io/download.js';
import fs from 'node:fs';

let pass = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { pass++; console.log('  ok  ' + n + (x ? '  (' + x + ')' : '')); } else { fail++; console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); } };

console.log('\n[1] 颜色语义冻结（改了就等于把说明书和实物对错位）');
{
  check('A 红 = 0xE5484D', COL_A === 0xE5484D, '0x' + COL_A.toString(16).toUpperCase());
  check('B 蓝 = 0x3B82F6', COL_B === 0x3B82F6, '0x' + COL_B.toString(16).toUpperCase());
  check('切割琥珀 = 0xF5A623', COL_CUT === 0xF5A623, '0x' + COL_CUT.toString(16).toUpperCase());
  check('A / B 不是同一色', COL_A !== COL_B);
  check('切割色与 A 红有明显差', Math.abs(((COL_CUT >> 16) & 255) - ((COL_A >> 16) & 255)) > 8);
  check('自发光色偏暗', COL_A_EM < COL_A && COL_B_EM < COL_B);
  check('CSS 变量与 JS 常量一致', CSS_SEM.a.toLowerCase() === '#' + COL_A.toString(16).padStart(6, '0').toLowerCase()
    && CSS_SEM.b.toLowerCase() === '#' + COL_B.toString(16).padStart(6, '0').toLowerCase(), CSS_SEM.a + ' / ' + CSS_SEM.b);
}

console.log('\n[2] 导出文件名');
{
  check('中文名去扩展名加后缀', exportStem('吸血魔兽.fbx') === '吸血魔兽+销钉版', exportStem('吸血魔兽.fbx'));
  check('带路径只取文件名', exportStem('C:/a/b/手办.stl') === '手办+销钉版', exportStem('C:/a/b/手办.stl'));
  check('反斜杠路径同样处理', exportStem('D:\\模型\\手办.3mf') === '手办+销钉版', exportStem('D:\\模型\\手办.3mf'));
  check('点号在名字里只砍最后一段', exportStem('v1.2 最终版.obj') === 'v1.2 最终版+销钉版', exportStem('v1.2 最终版.obj'));
  check('没有扩展名也照做', exportStem('model') === 'model+销钉版', exportStem('model'));
  check('空值回落 model', exportStem('') === 'model+销钉版' && exportStem(null) === 'model+销钉版');
  check('非法字符换下划线', exportStem('a:b*c?.fbx') === 'a_b_c_+销钉版', exportStem('a:b*c?.fbx'));
  const longName = '超'.repeat(120) + '.fbx';
  const stem = exportStem(longName);
  check('超长名截到 80 字以内', stem.length <= 80 + '+销钉版'.length, `${stem.length} 字`);
  check('两端不含空白', exportStem('  空格名  .stl') === '空格名+销钉版', exportStem('  空格名  .stl'));
}

console.log('\n[3] 零件名与面数');
{
  check('空格变下划线', safeName('part 1') === 'part_1', safeName('part 1'));
  check('Windows 非法字符全换掉', safeName('a\\b/c:d*e?f"g<h>i|j') === 'a_b_c_d_e_f_g_h_i_j', safeName('a\\b/c:d*e?f"g<h>i|j'));
  check('截 60 字', safeName('x'.repeat(80)).length === 60);
  check('中文原样保留', safeName('左件') === '左件');
  check('9999 不加万', fmtTris(9999) === '9,999', fmtTris(9999));
  check('10000 起用万', fmtTris(10000) === '1.0 万', fmtTris(10000));
  check('1234567 → 123.5 万', fmtTris(1234567) === '123.5 万', fmtTris(1234567));
  check('0 不炸', fmtTris(0) === '0', fmtTris(0));
  check('空值当 0', fmtTris(null) === '0' && fmtTris(undefined) === '0');
}

console.log('\n[4] 下载只有一条路径（不再手抄 createObjectURL）');
{
  /* 假 DOM / 假 URL / 假定时器：断言「建链接 → 挂上去 → 点 → 摘下来 → 排期撤销」 */
  const log = [];
  const fakeA = {
    href: '', download: '', rel: '', parentNode: null, removed: false,
    click() { log.push('click:' + this.download); },
    remove() { this.removed = true; log.push('remove'); },
  };
  let appended = null;
  const fakeBody = {
    appendChild(el) { appended = el; el.parentNode = fakeBody; log.push('append'); return el; },
    removeChild(el) { el.parentNode = null; log.push('removeChild'); },
  };
  const fakeDoc = { createElement: (t) => { log.push('create:' + t); return fakeA; }, body: fakeBody, documentElement: fakeBody };
  let revoked = null, scheduled = null;
  const fakeURL = { createObjectURL: () => 'blob:fake-1', revokeObjectURL: (u) => { revoked = u; } };
  const fakeTimers = { setTimeout: (fn, ms) => { scheduled = ms; fn(); return 1; } };

  const res = saveBlob({ size: 3 }, '零件+销钉版.3mf', { doc: fakeDoc, urlApi: fakeURL, timers: fakeTimers });
  check('返回 url 与文件名', res.url === 'blob:fake-1' && res.filename === '零件+销钉版.3mf');
  check('createElement 用的是 a', log.includes('create:a'));
  check('链接挂到了 body', log.includes('append'));
  check('点了链接（文件名正确）', log.includes('click:零件+销钉版.3mf'));
  check('点完从 DOM 摘掉', fakeA.parentNode === null, fakeA.removed ? 'remove()' : 'removeChild()');
  check('默认 4 s 后撤销', scheduled === 4000, `${scheduled} ms`);
  check('撤销的就是那个 url', revoked === 'blob:fake-1');

  const res2 = saveBlob({ size: 1 }, 'x.bin', { doc: fakeDoc, urlApi: fakeURL, timers: fakeTimers, delay: 5000 });
  check('延迟可覆盖', scheduled === 5000 && res2.filename === 'x.bin', `${scheduled} ms`);

  let threw = false;
  try { saveBlob({}, 'x', { doc: null, urlApi: null }); } catch (e) { threw = /不能下载/.test(e.message); }
  check('没有 DOM 时给明确错误', threw);
}

console.log('\n[5] 模块契约：不许反向依赖 UI');
{
  for (const f of ['src/core/colors.js', 'src/core/text.js', 'src/io/download.js']) {
    const src = fs.readFileSync(f, 'utf8');
    const bad = [/state\./, /\$\('/, /\bscene\b/, /window\.__dowel/].filter(re => re.test(src));
    check(`${f} 不碰 state / $() / scene / __dowel`, bad.length === 0, bad.map(String).join(', ') || '干净');
  }
  const main = fs.readFileSync('src/main.js', 'utf8');
  check('main.js 不再自己实现 createObjectURL', !/createObjectURL/.test(main));
  check('main.js 不再自己定义 safeName', !/function safeName/.test(main));
  check('main.js 不再自己定义 fmtTris', !/function fmtTris/.test(main));
  check('main.js 不再自己定义颜色常量', !/const COL_A = 0x/.test(main));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
