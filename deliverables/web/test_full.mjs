import puppeteer from 'puppeteer-core';
import fs from 'fs';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
const client = await page.createCDPSession();
await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/downloads' });

await page.goto('http://127.0.0.1:8123/', { waitUntil: 'networkidle0' });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Downloads/hZm-Vyft11gS4Csri1dbK.fbx');
await page.waitForFunction(() => window.__dowel.state.parts.length >= 15, { timeout: 180000 });
console.log('loaded', await page.evaluate(() => window.__dowel.state.parts.length));

await page.evaluate(() => {
  window.__dowel.selectByName('part_11');
  window.__dowel.selectByName('part_2', true);
  document.querySelector('#typeGroup button[data-type="dowel"]').click();
  document.querySelector('#size').value = '2.2';
  document.querySelector('#depth').value = '4';
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
console.log('info', await page.evaluate(() => {
  const i = window.__dowel.state.info;
  return { n: i.count, rms: +i.rms.toFixed(2), area: +i.area.toFixed(0) };
}));
const t0 = Date.now();
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.dowels.length > 0, { timeout: 180000 });
console.log('generated in', Date.now() - t0, 'ms');
await page.screenshot({ path: 'shots/04_fbx_result.png' });

await page.evaluate(() => { document.querySelector('#exportScope').value = 'changed'; });
await page.click('#btnExport');
for (let i = 0; i < 60; i++) {
  await new Promise(r => setTimeout(r, 1000));
  const files = fs.readdirSync('downloads').filter(f => f.endsWith('.zip'));
  if (files.length) { console.log('ZIP', files[0], fs.statSync('downloads/' + files[0]).size); break; }
}
await page.close();
await browser.disconnect();
