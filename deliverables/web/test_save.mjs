import puppeteer from 'puppeteer-core';
import fs from 'fs';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
await page.setCacheEnabled(false);
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300)); });
const client = await page.createCDPSession();
await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/downloads', eventsEnabled: true });
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile(
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_2.stl',
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_14.stl'
);
await page.waitForFunction(() => window.__dowel.state.parts.length >= 2, { timeout: 120000 });
await page.evaluate(() => { window.__dowel.selectByName('part_2'); window.__dowel.selectByName('part_14', true); });
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await page.click('#btnStep3');
await new Promise(r => setTimeout(r, 400));
console.log('btn exists', await page.evaluate(() => {
  const b = document.querySelector('#btnSavePlan');
  return b ? { visible: b.offsetParent !== null, disabled: b.disabled } : null;
}));
await page.click('#btnSavePlan');
await new Promise(r => setTimeout(r, 1500));
console.log('toast', await page.evaluate(() => document.querySelector('#toast').textContent));
console.log('files', fs.readdirSync('C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/downloads'));
await page.close(); await browser.disconnect();
