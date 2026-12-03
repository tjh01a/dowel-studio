import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null, protocolTimeout: 900000 });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
await page.setCacheEnabled(false);
const errs = [];
page.on('pageerror', e => errs.push(e.message.slice(0, 200)));
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
// 彩色单体：用 FBX 的一个零件不行（无色），改用彩色样本里的 arm_red
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/colored_pair.3mf');
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
// 只保留一个零件：选 arm_red 作为 A 再切割
await page.evaluate(() => { window.__dowel.selectByName('arm_red'); });
await new Promise(r => setTimeout(r, 400));
await page.evaluate(() => { window.__dowel.enterSplit(window.__dowel.state.parts.find(p => p.name === 'arm_red')); });
await new Promise(r => setTimeout(r, 600));
console.log('切面', await page.evaluate(() => window.__dowel.splitInfo));
const t0 = Date.now();
await page.evaluate(() => window.__dowel.confirmSplit());
await page.waitForFunction(() => window.__dowel.state.parts.some(p => p.name.endsWith('_A')), { timeout: 180000 });
await new Promise(r => setTimeout(r, 1200));
console.log('切割', Date.now() - t0, 'ms');
console.log(await page.evaluate(() => {
  const ps = window.__dowel.state.parts;
  const h = (m) => { const c = m.geometry.attributes.color; if (!c) return null; const k = new Map();
    for (let i = 0; i < c.array.length; i += 3*31) { const key=[c.array[i],c.array[i+1],c.array[i+2]].map(v=>Math.round(v*255)).join(','); k.set(key,(k.get(key)||0)+1); }
    return [...k.entries()].sort((a,b)=>b[1]-a[1])[0]; };
  return { parts: ps.map(p => p.name + '=' + JSON.stringify(h(p))), step: window.__dowel.stepInfo, info: !!window.__dowel.state.info };
}));
await page.screenshot({ path: 'shots/94_split_colored.png' });
console.log('错误', errs.length, errs.slice(0,2));
await page.close(); await browser.disconnect();
