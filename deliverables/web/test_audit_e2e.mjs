import puppeteer from 'puppeteer-core';

const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
await page.setCacheEnabled(false);
const errs = [];
page.on('pageerror', e => errs.push('PAGEERROR ' + e.message.slice(0, 200)));
page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 200)); });

let pass = 0, fail = 0; const fails = [];
const check = (n, c, x = '') => { if (c) pass++; else { fail++; fails.push(n + (x ? ' :: ' + x : '')); } };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const ev = (fn, ...a) => page.evaluate(fn, ...a);

await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);

// ---------- 1. 导入 ----------
check('初始在第 1 步', (await ev(() => window.__dowel.stepInfo)).step === 1);
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Downloads/hZm-Vyft11gS4Csri1dbK.fbx');
await page.waitForFunction(() => window.__dowel.state.parts.length >= 15, { timeout: 180000 });
await sleep(600);
check('导入后到第 2 步', (await ev(() => window.__dowel.stepInfo)).step === 2);
check('导入后透视开启', await ev(() => window.__dowel.state.xray === true));

// ---------- 2. 选关节 ----------
await ev(() => { window.__dowel.selectByName('part_11'); window.__dowel.selectByName('part_2', true); });
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await sleep(300);
const info = await ev(() => ({
  n: window.__dowel.state.info.count,
  ov: window.__dowel.overlap,
  txt: document.querySelector('#interfaceInfo').innerText,
  btn3: document.querySelector('#btnStep3').disabled,
}));
check('检测到接触点', info.n > 100, String(info.n));
check('测出互嵌', info.ov > 1, String(info.ov));
check('第 3 步按钮可用', info.btn3 === false);
check('界面提示互嵌', /互嵌/.test(info.txt));

// ---------- 3. 第 3 步 → 第 4 步 ----------
await page.click('#btnStep3'); await sleep(400);
check('到第 3 步', (await ev(() => window.__dowel.stepInfo)).step === 3);
const origTris = await ev(() => window.__dowel.state.a.geometry.index.count);
await page.click('#btnStep4'); await sleep(300);
check('到第 4 步', (await ev(() => window.__dowel.stepInfo)).step === 4);

// ---------- 4. 生成 ----------
const t0 = Date.now();
await ev(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 180000 });
const genMs = Date.now() - t0;
await sleep(700);
const g1 = await ev(() => ({
  hist: window.__dowel.state.history.length,
  dowels: window.__dowel.state.dowels.length,
  rings: window.__dowel.state.genRings.length,
  result: document.querySelector('#resultBody').innerText,
  isolated: window.__dowel.state.parts.filter(p => p.visible).length,
  exploded: window.__dowel.state.exploded,
}));
check('生成 1 组', g1.hist === 1);
check('生成 1 根销钉', g1.dowels === 1, String(g1.dowels));
check('孔口圆环 2 个', g1.rings === 2, String(g1.rings));
check('结果含孔径', /孔径 Ø2\.20/.test(g1.result));
check('结果含消除互嵌', /已消除互嵌/.test(g1.result));
check('生成后只显示 2 件', g1.isolated === 2, String(g1.isolated));
check('生成后自动分离', g1.exploded === true);
check('生成耗时 < 5s', genMs < 5000, genMs + 'ms');
check('生成时无 JS 报错', errs.length === 0, errs[0]);

// ---------- 5. 撤销 ----------
await page.click('#btnUndo'); await sleep(600);
const u = await ev(() => ({
  hist: window.__dowel.state.history.length,
  dowels: window.__dowel.state.dowels.length,
  tris: window.__dowel.state.a.geometry.index.count,
  nextJointHidden: document.querySelector('#btnNextJoint').classList.contains('hidden'),
}));
check('撤销后无历史', u.hist === 0);
check('撤销后销钉移除', u.dowels === 0);
check('撤销后几何还原', u.tris === origTris, `${u.tris} vs ${origTris}`);
check('撤销后隐藏“继续”按钮', u.nextJointHidden === true);

// ---------- 6. 再做一次 + 继续下一个关节 ----------
await page.click('#btnGenerate');
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 180000 });
await sleep(500);
await page.click('#btnNextJoint'); await sleep(700);
check('继续下一个回到第 2 步', (await ev(() => window.__dowel.stepInfo)).step === 2);
check('回到第 2 步显示全部零件', await ev(() => window.__dowel.state.parts.every(p => p.visible)));
await ev(() => { window.__dowel.selectByName('part_14'); window.__dowel.selectByName('part_13', true); });
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await sleep(300);
await page.click('#btnStep3'); await sleep(300);
await page.click('#btnStep4'); await sleep(200);
await ev(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 2, { timeout: 180000 });
await sleep(500);
const g2 = await ev(() => ({
  hist: window.__dowel.state.history.length,
  dowels: window.__dowel.state.dowels.length,
  list: document.querySelector('#historyList').innerText,
}));
check('第二组完成', g2.hist === 2);
check('累计 2 根销钉', g2.dowels === 2, String(g2.dowels));
check('列表显示两组', /part_11/.test(g2.list) && /part_14/.test(g2.list));

// ---------- 7. 手动布点（换到接触面更大的肩部） ----------
await page.click('#btnNextJoint'); await sleep(600);
await ev(() => { window.__dowel.selectByName('part_11'); window.__dowel.selectByName('part_2', true); });
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await sleep(400);
await page.click('#btnStep3'); await sleep(400);
await page.click('#placeGroup button[data-place="manual"]');
await sleep(700);
const pt = await ev(() => window.__dowel.screenOfContact());
await page.mouse.move(pt.x, pt.y);
await sleep(400);
const hov = await ev(() => window.__dowel.hoverInfo);
check('手动模式出幽灵预览', hov.ghost === true, JSON.stringify(hov));
await ev(() => { window.__dowel.addManualAtUV(2.6, 0); window.__dowel.addManualAtUV(-2.6, 0); });
await sleep(300);
const man = await ev(() => ({
  pegs: window.__dowel.state.manual.length,
  markers: window.__dowel.state.markers.length,
  rings: window.__dowel.state.rings.length,
  btn4: document.querySelector('#btnStep4').disabled,
}));
check('手动放 2 根', man.pegs === 2, String(man.pegs));
check('2 个实体标记', man.markers === 2);
check('4 个孔口圆环', man.rings === 4, String(man.rings));
check('布点后第 4 步可用', man.btn4 === false);
await ev(() => { window.__dowel.addManualAtUV(30, 30); });
await sleep(200);
check('接触面外被拒绝', (await ev(() => window.__dowel.state.manual.length)) === 2);
await page.click('#btnClearManual'); await sleep(300);
const clr = await ev(() => ({ pegs: window.__dowel.state.manual.length, rings: window.__dowel.state.rings.length, btn4: document.querySelector('#btnStep4').disabled }));
check('清空后 0 根', clr.pegs === 0);
check('清空后无圆环', clr.rings === 0);
check('清空后第 4 步禁用', clr.btn4 === true);

// ---------- 8. 平面切割 ----------
await ev(() => window.__dowel.setCut('plane'));
await sleep(500);
const cut = await ev(() => ({
  mode: window.__dowel.state.cutMode,
  panel: !document.querySelector('#cutPanel').classList.contains('hidden'),
  clearDisabled: document.querySelector('#clearFit').disabled,
}));
check('切面模式=plane', cut.mode === 'plane');
check('切面板展开', cut.panel === true);
check('互嵌开关置灰', cut.clearDisabled === true);
await ev(() => { window.__dowel.setCutParam('cutSize', 20); window.__dowel.setCutParam('cutTiltV', 8); window.__dowel.setCutParam('cutOffset', 0.4); });
await sleep(400);
await page.click('#placeGroup button[data-place="auto"]'); await sleep(300);
await page.click('#btnStep4'); await sleep(200);
await ev(() => window.__dowel.generate());
await sleep(400);
await page.waitForFunction(() => !window.__dowel.state.busy, { timeout: 180000 });
await sleep(600);
const cutRes = await ev(() => document.querySelector('#resultBody').innerText);
check('平面切割出结果', /平面切割/.test(cutRes), cutRes.slice(0, 80));
check('平面切割后销钉数合理', await ev(() => window.__dowel.state.dowels.length >= 2), String(await ev(() => window.__dowel.state.dowels.length)));

// ---------- 9. 视图工具 ----------
for (const [btn, name] of [['#btnSection', '剖面'], ['#btnIsolate', '只看A+B'], ['#btnXray', '透视'], ['#btnExplode', '分离']]) {
  await page.click(btn); await sleep(350);
  check(`${name}按钮不报错`, errs.length === 0, errs[0]);
}
await page.click('#btnSection'); await sleep(300); // 关掉剖面

// ---------- 10. 导出 ----------
const exp = await ev(async () => {
  document.querySelector('#exportScope').value = 'changed';
  const fbx = await window.__dowel.buildFBX();
  const zip = await window.__dowel.buildZip();
  const plan = window.__dowel.buildPlan();
  return { fbx: fbx.size, zip: zip.size, plan };
});
check('FBX 导出有内容', exp.fbx > 100000, String(exp.fbx));
check('ZIP 导出有内容', exp.zip > 50000, String(exp.zip));
check('布点 JSON 含零件', exp.plan && exp.plan.a && exp.plan.b);
check('布点 JSON 含参数', exp.plan && exp.plan.params && exp.plan.params.size === 2);

// ---------- 11. 错误路径：不接触的两件 ----------
await ev(() => { window.__dowel.setStep(2); });
await sleep(300);
await ev(() => {
  const d = window.__dowel;
  d.selectByName('part_11');
  if (d.state.a?.name !== 'part_11') d.selectByName('part_11');   // 若之前已选则先被取消，再选一次
  d.selectByName('part_13', true);
});
await sleep(1500);
const bad = await ev(() => ({
  info: !!window.__dowel.state.info,
  hud: document.querySelector('#selectionHud').innerText,
  btn3: document.querySelector('#btnStep3').disabled,
}));
check('不接触时无 info', bad.info === false);
check('不接触时第 3 步禁用', bad.btn3 === true);
check('不接触有提示', /没有接触面|缝隙/.test(bad.hud), bad.hud.slice(0, 60));

// ---------- 12. 重新载入模型后状态复位 ----------
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_11.stl', 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_2.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
await sleep(700);
const rel = await ev(() => ({
  ...window.__dowel.stepInfo,
  hist: window.__dowel.state.history.length,
  dowels: window.__dowel.state.dowels.length,
  cut: window.__dowel.state.cutMode,
  overlap: window.__dowel.state.overlap,
}));
check('重载后回到第 2 步', rel.step === 2, JSON.stringify(rel));
check('重载后历史清空', rel.hist === 0);
check('重载后销钉清空', rel.dowels === 0);
check('重载后切面复位', rel.cut === 'none');

check('全程无 JS 报错', errs.length === 0, errs.slice(0, 2).join(' | '));

console.log(`\n通过 ${pass} / 失败 ${fail}`);
fails.forEach(f => console.log('  FAIL', f));
if (errs.length) console.log('ERRORS:', errs.slice(0, 5));
await page.close();
await browser.disconnect();
