import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
for (const type of ['plug', 'dowel', 'snap', 'thread']) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1000 });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await page.goto('http://127.0.0.1:8123/', { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => window.__dowel);
  const input = await page.$('#fileInput');
  await input.uploadFile(
    'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_11.stl',
    'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_2.stl'
  );
  await page.waitForFunction(() => window.__dowel.state.parts.length >= 2, { timeout: 120000 });
  await page.evaluate((t) => {
    window.__dowel.selectByName('part_11');
    window.__dowel.selectByName('part_2', true);
    document.querySelector(`#typeGroup button[data-type="${t}"]`).click();
    document.querySelector('#size').value = '2.2';
    document.querySelector('#depth').value = '4';
  }, type);
  await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
  await page.evaluate(() => window.__dowel.generate());
  await new Promise(r => setTimeout(r, 2500));
  const res = await page.evaluate(() => ({
    toast: document.querySelector('#toast').textContent,
    cls: document.querySelector('#toast').className,
    result: document.querySelector('#resultBody').innerText.replace(/\n/g, ' | '),
    dowels: window.__dowel.state.dowels.length,
    trisA: window.__dowel.state.a.geometry.index.count / 3,
    trisB: window.__dowel.state.b.geometry.index.count / 3,
  }));
  console.log(type, JSON.stringify(res), 'ERRS', errs.slice(0, 2));
  if (type === 'snap' || type === 'thread') await page.screenshot({ path: `shots/type_${type}.png` });
  await page.close();
}
await browser.disconnect();
