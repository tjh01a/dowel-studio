import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
await page.setCacheEnabled(false);
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Downloads/hZm-Vyft11gS4Csri1dbK.fbx');
await page.waitForFunction(() => window.__dowel.state.parts.length >= 15, { timeout: 180000 });
await page.evaluate(() => {
  window.__dowel.selectByName('part_14');
  window.__dowel.selectByName('part_2', true);
  document.querySelector('#typeGroup button[data-type="dowel"]').click();
  document.querySelector('#size').value = '2.2';
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await page.click('#placeGroup button[data-place="manual"]');
await new Promise(r => setTimeout(r, 500));
console.log('XRAY', await page.evaluate(() => ({
  xray: window.__dowel.state.xray,
  opacities: window.__dowel.state.parts.slice(0, 3).map(p => p.material.opacity),
  aOpacity: window.__dowel.state.a.material.opacity,
})));
const pt = await page.evaluate(() => window.__dowel.screenOfContact());
await page.mouse.move(pt.x, pt.y);
await new Promise(r => setTimeout(r, 400));
await page.evaluate(() => window.__dowel.addManualAtUV(2.2, 0));
await new Promise(r => setTimeout(r, 400));
console.log('MARKER', await page.evaluate(() => ({
  count: window.__dowel.state.manual.length,
  geo: window.__dowel.state.markers[0]?.geometry.type,
  opacity: window.__dowel.state.markers[0]?.material.opacity,
})));
await page.screenshot({ path: 'shots/13_xray_manual.png' });
await page.close(); await browser.disconnect();
