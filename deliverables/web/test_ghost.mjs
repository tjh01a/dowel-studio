import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
await page.setCacheEnabled(false);
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Downloads/hZm-Vyft11gS4Csri1dbK.fbx');
await page.waitForFunction(() => window.__dowel.state.parts.length >= 15, { timeout: 180000 });
await page.evaluate(() => {
  window.__dowel.selectByName('part_11');
  window.__dowel.selectByName('part_2', true);
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await page.click('#placeGroup button[data-place="manual"]');
await new Promise(r => setTimeout(r, 600));
const pt = await page.evaluate(() => window.__dowel.screenOfContact());
await page.mouse.move(pt.x, pt.y);
await new Promise(r => setTimeout(r, 500));
console.log(await page.evaluate(() => {
  const s = window.__dowel.state;
  const g = s.a.parent.children.find(o => o.material && o.material.color && o.material.color.getHex() === 0x3fb950);
  const box = new (Object.getPrototypeOf(s.a).constructor === Object ? Object : Object)();
  const b = s.a.geometry.boundingBox;
  return {
    size: document.querySelector('#size').value,
    ghostScale: g ? [g.scale.x, g.scale.y, g.scale.z].map(v => +v.toFixed(2)) : null,
    ghostVisible: g ? g.visible : null,
    armSize: [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z].map(v => +v.toFixed(1)),
  };
}));
await page.close(); await browser.disconnect();
