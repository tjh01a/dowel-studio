import puppeteer from 'puppeteer-core';
import fs from 'fs';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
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
const dataUrl = await page.evaluate(async () => {
  const blob = await window.__dowel.buildZip();
  return await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
});
const b64 = dataUrl.split(',')[1];
fs.writeFileSync('downloads/test.zip', Buffer.from(b64, 'base64'));
console.log('ZIP bytes', fs.statSync('downloads/test.zip').size);
await page.close(); await browser.disconnect();
