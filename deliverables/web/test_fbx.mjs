import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'networkidle0' });
await page.waitForFunction(() => window.__dowel);
const t0 = Date.now();
const input = await page.$('#fileInput');
await input.uploadFile('C:/Users/10104/Downloads/hZm-Vyft11gS4Csri1dbK.fbx');
try {
  await page.waitForFunction(() => window.__dowel.state.parts.length > 0, { timeout: 180000 });
  const res = await page.evaluate(() => ({
    parts: window.__dowel.state.parts.length,
    tris: window.__dowel.state.parts.reduce((s, p) => s + p.geometry.index.count / 3, 0),
    names: window.__dowel.state.parts.slice(0, 4).map(p => p.name),
    toast: document.querySelector('#toast').textContent,
  }));
  console.log('FBX OK', Date.now() - t0, 'ms', JSON.stringify(res));
  await page.screenshot({ path: 'shots/03_fbx.png' });
} catch (e) {
  console.log('FBX FAIL', Date.now() - t0, 'ms', e.message.slice(0, 200));
  console.log('STATE', await page.evaluate(() => ({ toast: document.querySelector('#toast').textContent, loading: document.querySelector('#loadingText').textContent })));
}
await page.close();
await browser.disconnect();
