import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
await page.setCacheEnabled(false);
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'networkidle0' });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile(
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_11.stl',
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_2.stl'
);
await page.waitForFunction(() => window.__dowel.state.parts.length >= 2, { timeout: 120000 });
await page.evaluate(() => { window.__dowel.selectByName('part_11'); window.__dowel.selectByName('part_2', true); document.querySelector('#typeGroup button[data-type="dowel"]').click(); });
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await page.evaluate(() => window.__dowel.generate());
await new Promise(r => setTimeout(r, 2000));
console.log(await page.evaluate(() => {
  const p = document.querySelector('#panel');
  const c = document.querySelector('#resultCard');
  return { scrollTop: p.scrollTop, sh: p.scrollHeight, ch: p.clientHeight, cardTop: c.getBoundingClientRect().top, cardH: c.offsetHeight, hidden: c.classList.contains('hidden') };
}));
await page.evaluate(() => { document.querySelector('#panel').scrollTop = 9999; });
await new Promise(r => setTimeout(r, 300));
console.log('after manual scroll', await page.evaluate(() => document.querySelector('#panel').scrollTop));
await page.screenshot({ path: 'shots/scroll_test.png' });
await page.close(); await browser.disconnect();
