import puppeteer from 'puppeteer-core';
import fs from 'fs';

const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null, protocolTimeout: 900000 });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
await page.setCacheEnabled(false);
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300)); });

await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Desktop/多色吸血魔兽.3mf');
await page.waitForFunction(() => window.__dowel.state.parts.length > 0, { timeout: 300000 });
await new Promise(r => setTimeout(r, 800));

// 找一对真正接触的零件
const pair = await page.evaluate(async () => {
  const ps = window.__dowel.state.parts;
  const centers = ps.map(p => {
    p.geometry.computeBoundingBox();
    const c = p.geometry.boundingBox.getCenter(new (p.position.constructor)());
    return { name: p.name, c, size: p.geometry.boundingBox.getSize(new (p.position.constructor)()) };
  });
  const cands = [];
  const tris = ps.map(p => p.geometry.index.count / 3);
  for (let i = 0; i < centers.length; i++) for (let j = i + 1; j < centers.length; j++) {
    if (tris[i] > 200000 || tris[j] > 200000) continue;   // 挑小零件，避免测试过慢
    const d = centers[i].c.distanceTo(centers[j].c);
    cands.push({ a: centers[i].name, b: centers[j].name, d });
  }
  cands.sort((x, y) => x.d - y.d);
  for (const c of cands.slice(0, 6)) {
    window.__dowel.selectByName(c.a);
    window.__dowel.selectByName(c.b, true);
    await new Promise(r => setTimeout(r, 1200));
    const i = window.__dowel.state.info;
    if (i && i.area > 12) return { a: c.a, b: c.b, n: i.count, area: i.area };
  }
  return null;
});
console.log('接触对', pair);
if (!pair) { console.log('没找到接触对'); await page.close(); await browser.disconnect(); process.exit(0); }

// 记录 A 的颜色直方图（生成前）
const before = await page.evaluate(() => {
  const hist = new Map();
  const p = window.__dowel.state.a;
  const c = p.geometry.attributes.color.array;
  for (let i = 0; i < c.length; i += 3 * 31) {
    const k = `${Math.round(c[i] * 255)},${Math.round(c[i + 1] * 255)},${Math.round(c[i + 2] * 255)}`;
    hist.set(k, (hist.get(k) || 0) + 1);
  }
  return [...hist.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4);
});
console.log('生成前 A 颜色', before);

// 小关节用细销钉
await page.evaluate(() => {
  document.querySelector('#size').value = '1.5';
  document.querySelector('#depth').value = '2.5';
});
await page.click('#btnStep3'); await new Promise(r => setTimeout(r, 300));
await page.click('#btnStep4'); await new Promise(r => setTimeout(r, 200));
const t0 = Date.now();
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 300000 });
const genMs = Date.now() - t0;
await new Promise(r => setTimeout(r, 600));
const after = await page.evaluate(() => {
  const hist = new Map();
  const p = window.__dowel.state.a;
  if (!p.geometry.attributes.color) return null;
  const c = p.geometry.attributes.color.array;
  for (let i = 0; i < c.length; i += 3 * 31) {
    const k = `${Math.round(c[i] * 255)},${Math.round(c[i + 1] * 255)},${Math.round(c[i + 2] * 255)}`;
    hist.set(k, (hist.get(k) || 0) + 1);
  }
  return [...hist.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4);
});
console.log('生成耗时', genMs, 'ms');
console.log('生成后 A 颜色', after);
console.log('结果', await page.evaluate(() => document.querySelector('#resultBody').innerText.replace(/\n/g, ' | ').slice(0, 200)));
await page.screenshot({ path: 'shots/81_colored_after_cut.png' });

// 导出 3MF
const t1 = Date.now();
const dataUrl = await page.evaluate(async () => {
  const blob = await window.__dowel.build3MFBlob();
  return await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
});
const buf = Buffer.from(dataUrl.split(',')[1], 'base64');
fs.writeFileSync('downloads/colored_out.3mf', buf);
console.log('导出 3MF', (buf.length / 1048576).toFixed(2), 'MB', Date.now() - t1, 'ms');

await page.close();
await browser.disconnect();
