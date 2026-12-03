import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300)); });
await page.setCacheEnabled(false);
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
  document.querySelector('#size').value = '2.2';
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });

// 切手动
await page.click('#placeGroup button[data-place="manual"]');
const pt = await page.evaluate(() => window.__dowel.screenOfContact());
console.log('contact screen', pt);
await page.mouse.move(pt.x, pt.y);
await new Promise(r => setTimeout(r, 600));
console.log('HOVER', await page.evaluate(() => ({
  ghost: window.__dowel.state.ghost ? true : document.querySelector('canvas') ? 'canvas' : false,
  hover: !!window.__dowel.state.hoverPoint,
  ghostVisible: !!window.__dowel.state.ghostVisible,
})));
await page.screenshot({ path: 'shots/05_manual_hover.png' });

// 放两根
await page.evaluate(() => {
  window.__dowel.addManualAtUV(0, 2.6);
  window.__dowel.addManualAtUV(0, -2.6);
});
console.log('manual', await page.evaluate(() => window.__dowel.state.manual.length));
await page.screenshot({ path: 'shots/06_manual_pegs.png' });

await page.evaluate(() => window.__dowel.generate());
await new Promise(r => setTimeout(r, 2500));
console.log('RESULT', await page.evaluate(() => ({
  pegs: window.__dowel.state.lastPegs.length,
  exploded: window.__dowel.state.exploded,
  tools: !document.querySelector('#viewTools').classList.contains('hidden'),
  toast: document.querySelector('#toast').textContent,
  text: document.querySelector('#resultBody').innerText.replace(/\n/g, ' | '),
})));
await page.screenshot({ path: 'shots/07_manual_result.png' });

// 合拢
await page.click('#btnExplode');
await new Promise(r => setTimeout(r, 400));
console.log('COLLAPSE', await page.evaluate(() => ({ exploded: window.__dowel.state.exploded, apos: window.__dowel.state.a.position.toArray() })));
await page.screenshot({ path: 'shots/08_collapsed.png' });
await page.close(); await browser.disconnect();
