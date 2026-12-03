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

// 单体 STL
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_11.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 1, { timeout: 120000 });
await sleep(600);
console.log('导入单体', await page.evaluate(() => window.__dowel.state.parts.map(p => p.name)));

// 进入切割
await page.click('#btnSplitStart');
await sleep(700);
console.log('切割模式', await page.evaluate(() => ({
  split: window.__dowel.splitInfo,
  panel: !document.querySelector('#splitPanel').classList.contains('hidden'),
  gizmo: !!document.querySelector('#splitInfo').innerText,
  info: document.querySelector('#splitInfo').innerText.replace(/\n/g, ' | '),
})));
await page.screenshot({ path: 'shots/90_split_enter.png' });

// 移动 / 旋转 / 缩放
await page.evaluate(() => window.__dowel.moveSplitAlongNormal(4));
await sleep(300);
const moved = await page.evaluate(() => window.__dowel.splitInfo);
await page.evaluate(() => window.__dowel.rotateSplit([0, 1, 0], 20));
await sleep(300);
const rotated = await page.evaluate(() => window.__dowel.splitInfo);
await page.evaluate(() => window.__dowel.scaleSplit(32));
await sleep(300);
const scaled = await page.evaluate(() => window.__dowel.splitInfo);
console.log('移动后', moved);
console.log('旋转后', rotated);
console.log('缩放后', scaled);
await page.screenshot({ path: 'shots/91_split_adjusted.png' });

// 确认切割
await page.click('#btnSplitOk');
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
await sleep(1500);
console.log('切开后', await page.evaluate(() => ({
  parts: window.__dowel.state.parts.map(p => p.name),
  a: window.__dowel.state.a?.name,
  b: window.__dowel.state.b?.name,
  info: window.__dowel.state.info ? { n: window.__dowel.state.info.count, area: +window.__dowel.state.info.area.toFixed(1) } : null,
  step: window.__dowel.stepInfo,
})));
await page.screenshot({ path: 'shots/92_split_done.png' });

// 继续：布点 + 生成
await page.click('#btnStep3'); await sleep(400);
await page.click('#btnStep4'); await sleep(300);
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 180000 });
await sleep(800);
console.log('生成', await page.evaluate(() => document.querySelector('#resultBody').innerText.replace(/\n/g, ' | ').slice(0, 160)));
await page.screenshot({ path: 'shots/93_split_result.png' });

console.log('错误', errs.length, errs.slice(0, 3));
await page.close();
await browser.disconnect();
