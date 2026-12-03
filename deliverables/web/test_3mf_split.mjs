import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null, protocolTimeout: 900000 });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
await page.setCacheEnabled(false);
const errs = []; page.on('pageerror', e => errs.push(e.message.slice(0,200)));
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Desktop/多色吸血魔兽.3mf');
await page.waitForFunction(() => window.__dowel.state.parts.length > 0, { timeout: 300000 });
await new Promise(r => setTimeout(r, 800));
const target = await page.evaluate(() => {
  const p = window.__dowel.state.parts.find(x => { const t = x.geometry.index.count/3; return t > 60000 && t < 120000; });
  if (!p) return null;
  window.__dowel.enterSplit(p);
  return p.name;
});
console.log('目标零件', target);
await new Promise(r => setTimeout(r, 700));
const t0 = Date.now();
await page.evaluate(() => window.__dowel.confirmSplit());
await page.waitForFunction(() => window.__dowel.state.parts.some(p => p.name.endsWith('_A')), { timeout: 300000 });
await new Promise(r => setTimeout(r, 1200));
console.log('切割耗时', Date.now() - t0, 'ms');
console.log(await page.evaluate(() => ({
  total: window.__dowel.state.parts.length,
  a: window.__dowel.state.a?.name, b: window.__dowel.state.b?.name,
  info: window.__dowel.state.info ? { n: window.__dowel.state.info.count, area: +window.__dowel.state.info.area.toFixed(1) } : null,
  colored: window.__dowel.state.parts.filter(p => p.name.endsWith('_A') || p.name.endsWith('_B')).map(p => !!p.geometry.attributes.color),
})));
await page.screenshot({ path: 'shots/95_3mf_split.png' });
console.log('错误', errs.length, errs.slice(0,2));
await page.close(); await browser.disconnect();
