import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
await page.setCacheEnabled(false);
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300)); });
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
const t0 = Date.now();
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Desktop/多色吸血魔兽.3mf');
await page.waitForFunction(() => window.__dowel.state.parts.length > 0, { timeout: 300000 });
const ms = Date.now() - t0;
await new Promise(r => setTimeout(r, 1500));
console.log('加载', ms, 'ms', await page.evaluate(() => ({
  parts: window.__dowel.state.parts.length,
  tris: window.__dowel.state.parts.reduce((s, p) => s + p.geometry.index.count / 3, 0),
  colored: window.__dowel.state.parts.filter(p => !!p.geometry.attributes.color).length,
  fileInfo: document.querySelector('#fileInfo').textContent,
})));
await page.evaluate(() => { document.querySelector('#btnXray').click(); });  // 关透视看颜色
await new Promise(r => setTimeout(r, 800));
await page.screenshot({ path: 'shots/80_3mf_colored.png' });
await page.close(); await browser.disconnect();
