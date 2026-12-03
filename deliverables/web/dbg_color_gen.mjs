import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null, protocolTimeout: 900000 });
const page = await browser.newPage();
await page.setViewport({ width: 1200, height: 800 });
await page.setCacheEnabled(false);
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 200)));
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Desktop/多色吸血魔兽.3mf');
await page.waitForFunction(() => window.__dowel.state.parts.length > 0, { timeout: 300000 });
console.log('parts', await page.evaluate(() => window.__dowel.state.parts.map(p => [p.name, p.geometry.index.count/3]).filter(x => x[1] < 200000).slice(0,6)));
// 选两个相邻小零件
const pair = await page.evaluate(async () => {
  const ps = window.__dowel.state.parts.filter(p => p.geometry.index.count/3 < 200000);
  const V = ps[0].position.constructor;
  const cs = ps.map(p => { p.geometry.computeBoundingBox(); return p.geometry.boundingBox.getCenter(new V()); });
  let best = null, bd = 1e9;
  for (let i=0;i<ps.length;i++) for (let j=i+1;j<ps.length;j++) { const d=cs[i].distanceTo(cs[j]); if(d<bd){bd=d;best=[ps[i].name,ps[j].name];} }
  return best;
});
console.log('候选对', pair);
await page.evaluate((a,b) => { window.__dowel.selectByName(a); window.__dowel.selectByName(b,true); }, pair[0], pair[1]);
await new Promise(r=>setTimeout(r,2500));
console.log('info', await page.evaluate(() => !!window.__dowel.state.info));
await page.evaluate(() => { window.__dowel.generate(); });
for (let i=0;i<12;i++) {
  await new Promise(r=>setTimeout(r,5000));
  const st = await page.evaluate(() => ({ busy: window.__dowel.state.busy, h: window.__dowel.state.history.length, toast: document.querySelector('#toast').textContent, load: document.querySelector('#loadingText').textContent }));
  console.log(i*5+5+'s', st);
  if (!st.busy) break;
}
await page.close(); await browser.disconnect();
