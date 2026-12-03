import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
page.on('console', m => console.log('PAGE', m.type(), m.text().slice(0, 400)));
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 400)));
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'networkidle0' });
await page.waitForFunction(() => window.__dowel);
const input = await page.$('#fileInput');
await input.uploadFile(
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_11.stl',
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_2.stl'
);
await page.waitForFunction(() => window.__dowel.state.parts.length >= 2, { timeout: 120000 });
await page.evaluate(() => { window.__dowel.selectByName('part_11'); window.__dowel.selectByName('part_2', true); });
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
console.log('BEFORE', await page.evaluate(() => ({busy: window.__dowel.state.busy, a: window.__dowel.state.a?.name, b: window.__dowel.state.b?.name, info: !!window.__dowel.state.info})));
await page.evaluate(() => window.__dowel.generate());
await new Promise(r => setTimeout(r, 3000));
console.log('AFTER', await page.evaluate(() => ({
  busy: window.__dowel.state.busy,
  dowels: window.__dowel.state.dowels.length,
  toast: document.querySelector('#toast').textContent,
  toastClass: document.querySelector('#toast').className,
  result: document.querySelector('#resultBody').innerText.slice(0, 200),
  loadingHidden: document.querySelector('#loading').classList.contains('hidden'),
})));
await page.screenshot({ path: 'shots/debug.png' });
await browser.disconnect();
