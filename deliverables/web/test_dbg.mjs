import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
await page.setCacheEnabled(false);
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 200)));
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile(
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_11.stl',
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_2.stl'
);
await page.waitForFunction(() => window.__dowel.state.parts.length >= 2, { timeout: 120000 });
await page.evaluate(() => {
  window.__dowel.selectByName('part_11');
  window.__dowel.selectByName('part_2', true);
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 120000 });
await new Promise(r => setTimeout(r, 600));
console.log(await page.evaluate(() => {
  const s = window.__dowel.state;
  const m = s.a.material;
  const pl = m.clippingPlanes && m.clippingPlanes[0];
  const b = new (window.THREE ? window.THREE.Box3 : Object)();
  return {
    section: s.section,
    hasPlane: !!pl,
    normal: pl ? [pl.normal.x, pl.normal.y, pl.normal.z].map(v => +v.toFixed(3)) : null,
    constant: pl ? +pl.constant.toFixed(2) : null,
    cam: [s.a.parent ? 0 : 0],
    infoCenter: s.info.center.toArray().map(v => +v.toFixed(1)),
    peg: s.lastPegs.map(p => p.toArray().map(v => +v.toFixed(1))),
    side: m.side,
    camPos: (() => { const c = document.querySelector('canvas'); return null; })(),
  };
}));
await page.close();
await browser.disconnect();
