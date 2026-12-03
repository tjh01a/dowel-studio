import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
await page.setCacheEnabled(false);
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 200)));
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile(
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_14.stl',
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_13.stl'
);
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
await page.evaluate(() => { window.__dowel.selectByName('part_14'); window.__dowel.selectByName('part_13', true); });
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await page.click('#btnStep3'); await new Promise(r=>setTimeout(r,300));
await page.click('#btnStep4'); await new Promise(r=>setTimeout(r,200));

// 第一次：消除互嵌
await page.evaluate(() => window.__dowel.generate());
await new Promise(r=>setTimeout(r,2500));
console.log('第1次', await page.evaluate(() => ({ h: window.__dowel.state.history.length, t: document.querySelector('#toast').textContent })));

// 第二次：同一对，切面模式
await page.evaluate(() => window.__dowel.setStep(3));
await new Promise(r=>setTimeout(r,300));
await page.evaluate(() => { window.__dowel.setCut('plane'); window.__dowel.setCutParam('cutSize', 20); });
await new Promise(r=>setTimeout(r,300));
await page.click('#btnStep4'); await new Promise(r=>setTimeout(r,200));
await page.evaluate(() => window.__dowel.generate());
await new Promise(r=>setTimeout(r,3500));
console.log('第2次', await page.evaluate(() => ({ h: window.__dowel.state.history.length, t: document.querySelector('#toast').textContent, busy: window.__dowel.state.busy })));
await page.close(); await browser.disconnect();
