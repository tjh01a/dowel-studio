import puppeteer from 'puppeteer-core';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000, deviceScaleFactor: 1 });
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('PAGE', m.type(), m.text().slice(0, 300)); });
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));

await page.setCacheEnabled(false);
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'networkidle0' });
await page.waitForFunction(() => window.__dowel, { timeout: 30000 });
console.log('app ready');

const input = await page.$('#fileInput');
await input.uploadFile(
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_11.stl',
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_2.stl'
);
await page.waitForFunction(() => window.__dowel.state.parts.length >= 2, { timeout: 120000 });
console.log('parts', await page.evaluate(() => window.__dowel.state.parts.map(p => p.name)));

await page.evaluate(() => {
  window.__dowel.selectByName('part_11');
  window.__dowel.selectByName('part_2', true);
  document.querySelector('#typeGroup button[data-type="dowel"]').click();
  const sz = document.querySelector('#size');
  sz.value = '2.2';
  sz.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
console.log('info', await page.evaluate(() => {
  const i = window.__dowel.state.info;
  return { count: i.count, rms: +i.rms.toFixed(3), area: +i.area.toFixed(1) };
}));

await page.screenshot({ path: 'shots/01_selected.png' });

const t0 = Date.now();
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.dowels.length > 0, { timeout: 180000 });
console.log('generate ms', Date.now() - t0, 'dowels', await page.evaluate(() => window.__dowel.state.dowels.length));

await page.screenshot({ path: 'shots/02_result.png' });
const txt = await page.evaluate(() => document.querySelector('#resultBody').innerText);
console.log('RESULT_TEXT\n' + txt);
await browser.disconnect();
