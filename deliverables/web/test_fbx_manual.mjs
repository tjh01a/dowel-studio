import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
await page.setCacheEnabled(false);
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'networkidle0' });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Downloads/hZm-Vyft11gS4Csri1dbK.fbx');
await page.waitForFunction(() => window.__dowel.state.parts.length >= 15, { timeout: 180000 });
await page.evaluate(() => {
  window.__dowel.selectByName('part_11');
  window.__dowel.selectByName('part_2', true);
  document.querySelector('#typeGroup button[data-type="dowel"]').click();
  document.querySelector('#size').value = '2.2';
  document.querySelector('#placeGroup button[data-place="manual"]').click();
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
const pt = await page.evaluate(() => window.__dowel.screenOfContact());
await page.mouse.move(pt.x, pt.y);
await new Promise(r => setTimeout(r, 500));
console.log('HOVER', await page.evaluate(() => window.__dowel.hoverInfo));
await page.screenshot({ path: 'shots/09_fbx_hover.png' });
await page.evaluate(() => { window.__dowel.addManualAtUV(2.6, 0); window.__dowel.addManualAtUV(-2.6, 0); });
await page.evaluate(() => window.__dowel.generate());
await new Promise(r => setTimeout(r, 2500));
console.log('RESULT', await page.evaluate(() => ({
  pegs: window.__dowel.state.lastPegs.length,
  exploded: window.__dowel.state.exploded,
  toast: document.querySelector('#toast').textContent,
})));
await page.screenshot({ path: 'shots/10_fbx_manual_result.png' });
await page.close(); await browser.disconnect();
