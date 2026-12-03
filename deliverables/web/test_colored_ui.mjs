import puppeteer from 'puppeteer-core';
import fs from 'fs';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null, protocolTimeout: 600000 });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
await page.setCacheEnabled(false);
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 200)));
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 200)); });
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/colored_pair.3mf');
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
await new Promise(r => setTimeout(r, 600));
console.log('导入', await page.evaluate(() => ({
  parts: window.__dowel.state.parts.map(p => p.name),
  colored: window.__dowel.state.parts.every(p => !!p.geometry.attributes.color),
  palette: window.__dowel.state.palette,
})));
await page.evaluate(() => { window.__dowel.selectByName('arm_red'); window.__dowel.selectByName('body_dark', true); });
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await page.click('#btnStep3'); await new Promise(r => setTimeout(r, 300));
await page.click('#btnStep4'); await new Promise(r => setTimeout(r, 200));
const t0 = Date.now();
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 300000 });
console.log('生成', Date.now() - t0, 'ms');
await new Promise(r => setTimeout(r, 800));
console.log('切割后颜色', await page.evaluate(() => {
  const h = (mesh) => {
    const c = mesh.geometry.attributes.color;
    if (!c) return null;
    const m = new Map();
    for (let i = 0; i < c.array.length; i += 3 * 29) {
      const k = [c.array[i], c.array[i+1], c.array[i+2]].map(v => Math.round(v*255)).join(',');
      m.set(k, (m.get(k) || 0) + 1);
    }
    return [...m.entries()].sort((a,b)=>b[1]-a[1]).slice(0,3);
  };
  return { A: h(window.__dowel.state.a), B: h(window.__dowel.state.b) };
}));
await page.screenshot({ path: 'shots/82_colored_result.png' });
// 导出 3MF
const dataUrl = await page.evaluate(async () => {
  const blob = await window.__dowel.build3MFBlob();
  return await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
});
fs.writeFileSync('downloads/colored_pair_out.3mf', Buffer.from(dataUrl.split(',')[1], 'base64'));
console.log('导出 3MF', (fs.statSync('downloads/colored_pair_out.3mf').size/1048576).toFixed(2), 'MB');
await page.close(); await browser.disconnect();
