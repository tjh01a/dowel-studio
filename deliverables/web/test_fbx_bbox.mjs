import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'networkidle0' });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Downloads/hZm-Vyft11gS4Csri1dbK.fbx');
await page.waitForFunction(() => window.__dowel.state.parts.length >= 15, { timeout: 180000 });
console.log(await page.evaluate(() => {
  const out = {};
  for (const p of window.__dowel.state.parts) {
    if (p.name === 'part_11' || p.name === 'part_2' || p.name === 'part_3') {
      const b = p.geometry.boundingBox;
      out[p.name] = { min: [b.min.x, b.min.y, b.min.z].map(v => +v.toFixed(2)), max: [b.max.x, b.max.y, b.max.z].map(v => +v.toFixed(2)) };
    }
  }
  return out;
}));
await page.close(); await browser.disconnect();
