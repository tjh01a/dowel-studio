import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const cases = [
  { type: 'plug', style: 'frustum', shape: 'hex', centered: true },
  { type: 'dowel', style: 'prism', shape: 'square', centered: false },
  { type: 'dowel', style: 'prism', shape: 'triangle', centered: false },
];
for (const c of cases) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.goto('http://127.0.0.1:8123/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => window.__dowel);
  await (await page.$('#fileInput')).uploadFile(
    'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_11.stl',
    'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_2.stl'
  );
  await page.waitForFunction(() => window.__dowel.state.parts.length >= 2, { timeout: 120000 });
  await page.evaluate((c) => {
    window.__dowel.selectByName('part_11');
    window.__dowel.selectByName('part_2', true);
    document.querySelector(`#typeGroup button[data-type="${c.type}"]`).click();
    document.querySelector('#style').value = c.style;
    document.querySelector('#shape').value = c.shape;
    document.querySelector('#centered').checked = c.centered;
  }, c);
  await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
  await page.evaluate(() => window.__dowel.generate());
  await new Promise(r => setTimeout(r, 2000));
  console.log(JSON.stringify(c), await page.evaluate(() => ({
    toast: document.querySelector('#toast').textContent,
    ok: document.querySelector('#toast').className.includes('ok'),
    trisA: window.__dowel.state.a.geometry.index.count / 3,
    trisB: window.__dowel.state.b.geometry.index.count / 3,
    dowels: window.__dowel.state.dowels.length,
  })), 'ERRS', errs.slice(0, 1));
  await page.close();
}
await browser.disconnect();
