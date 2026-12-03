import puppeteer from 'puppeteer-core';

const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null, protocolTimeout: 600000 });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
await page.setCacheEnabled(false);
const errs = [];
page.on('pageerror', e => errs.push(e.message.slice(0, 200)));
page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_11.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 1, { timeout: 120000 });
await sleep(500);

// 左右键选择测试（先导入两个零件的文件）
await (await page.$('#fileInput')).uploadFile(
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_11.stl',
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_2.stl'
);
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
await sleep(600);

const pa = await page.evaluate(() => window.__dowel.findVisiblePoint('part_11'));
const pb = await page.evaluate(() => window.__dowel.findVisiblePoint('part_2'));
await page.mouse.click(pa.x, pa.y, { button: 'left' });
await sleep(500);
console.log('左键选 A:', await page.evaluate(() => window.__dowel.state.a?.name));
await page.mouse.click(pb.x, pb.y, { button: 'right' });
await sleep(500);
console.log('右键选 B:', await page.evaluate(() => window.__dowel.state.b?.name));
await page.mouse.click(pa.x, pa.y, { button: 'left' });
await sleep(400);
console.log('再左键（应取消 A 并重选）:', await page.evaluate(() => ({ a: window.__dowel.state.a?.name, b: window.__dowel.state.b?.name })));

// 圈选切面
await page.evaluate(() => {
  const p = window.__dowel.state.parts.find(x => x.name.includes('part_11'));
  window.__dowel.enterSplit(p);
});
await sleep(800);
console.log('切割面板', await page.evaluate(() => ({
  split: window.__dowel.splitInfo,
  hasLasso: !!document.querySelector('#btnLasso'),
  sliders: ['#splitPos', '#splitRot', '#splitSize'].map(s => !!document.querySelector(s)),
})));
await page.screenshot({ path: 'shots/100_split_panel.png' });

// 用一圈屏幕坐标模拟圈选
const lasso = await page.evaluate(() => {
  const r = document.querySelector('#c').getBoundingClientRect();
  const cx = r.width / 2, cy = r.height / 2;
  const pts = [];
  for (let i = 0; i < 24; i++) {
    const a = i / 24 * Math.PI * 2;
    pts.push([cx + Math.cos(a) * 90, cy + Math.sin(a) * 120]);
  }
  return pts;
});
await page.evaluate((poly) => window.__dowel.lassoSelect(poly), lasso);
await sleep(700);
console.log('圈选后', await page.evaluate(() => window.__dowel.splitInfo));
await page.screenshot({ path: 'shots/101_lasso_plane.png' });

// 滑块微调
await page.evaluate(() => {
  const el = document.querySelector('#splitPos'); el.value = '3'; el.dispatchEvent(new Event('input', { bubbles: true }));
  const sz = document.querySelector('#splitSize'); sz.value = '40'; sz.dispatchEvent(new Event('input', { bubbles: true }));
});
await sleep(400);
console.log('滑块后', await page.evaluate(() => ({ split: window.__dowel.splitInfo, pos: document.querySelector('#splitPosVal').textContent, size: document.querySelector('#splitSizeVal').textContent })));

// 确认切割
await page.click('#btnSplitOk');
await page.waitForFunction(() => window.__dowel.state.parts.some(p => p.name.endsWith('_A')), { timeout: 180000 });
await sleep(1200);
console.log('切开', await page.evaluate(() => ({
  parts: window.__dowel.state.parts.map(p => p.name),
  info: window.__dowel.state.info ? window.__dowel.state.info.count : null,
  step: window.__dowel.stepInfo,
})));
await page.screenshot({ path: 'shots/102_lasso_cut.png' });
console.log('错误', errs.length, errs.slice(0, 3));
await page.close();
await browser.disconnect();
