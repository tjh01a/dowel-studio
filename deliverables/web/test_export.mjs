import puppeteer from 'puppeteer-core';
import fs from 'fs';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300)); });
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
const client = await page.createCDPSession();
await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/downloads', eventsEnabled: true });
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'networkidle0' });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile(
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_11.stl',
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_2.stl'
);
await page.waitForFunction(() => window.__dowel.state.parts.length >= 2, { timeout: 120000 });
await page.evaluate(() => {
  window.__dowel.selectByName('part_11');
  window.__dowel.selectByName('part_2', true);
  document.querySelector('#typeGroup button[data-type="dowel"]').click();
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.dowels.length > 0, { timeout: 120000 });
await page.evaluate(() => { document.querySelector('#exportScope').value = 'changed'; });
console.log('clicking export, btn disabled?', await page.evaluate(() => document.querySelector('#btnExport').disabled));
await page.click('#btnExport');
for (let i = 0; i < 40; i++) {
  await new Promise(r => setTimeout(r, 500));
  const files = fs.readdirSync('downloads');
  if (files.length) { console.log('FILES', files, files.map(f => fs.statSync('downloads/' + f).size)); break; }
  if (i === 39) console.log('NO FILE', await page.evaluate(() => document.querySelector('#toast').textContent));
}
await page.close(); await browser.disconnect();
