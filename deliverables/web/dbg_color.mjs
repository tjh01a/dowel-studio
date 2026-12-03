import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
await page.setCacheEnabled(false);
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Desktop/多色吸血魔兽.3mf');
await page.waitForFunction(() => window.__dowel.state.parts.length > 0, { timeout: 300000 });
console.log(await page.evaluate(() => {
  const hist = new Map();
  for (const p of window.__dowel.state.parts) {
    const c = p.geometry.attributes.color.array;
    for (let i = 0; i < c.length; i += 3 * 41) {
      const k = `${Math.round(c[i] * 255)},${Math.round(c[i + 1] * 255)},${Math.round(c[i + 2] * 255)}`;
      hist.set(k, (hist.get(k) || 0) + 1);
    }
  }
  return [...hist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
}));
await page.close(); await browser.disconnect();
