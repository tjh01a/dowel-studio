import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300)); });
await page.goto('http://127.0.0.1:8123/', { waitUntil: 'networkidle0' });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Downloads/hZm-Vyft11gS4Csri1dbK.fbx');
await page.waitForFunction(() => window.__dowel.state.parts.length >= 15, { timeout: 180000 });
console.log('NAMES', await page.evaluate(() => window.__dowel.state.parts.map(p => p.name)));
console.log('SELECT1', await page.evaluate(() => window.__dowel.selectByName('part_11')));
console.log('SELECT2', await page.evaluate(() => window.__dowel.selectByName('part_2', true)));
await new Promise(r => setTimeout(r, 12000));
console.log('STATE', await page.evaluate(() => ({
  a: window.__dowel.state.a?.name, b: window.__dowel.state.b?.name,
  info: window.__dowel.state.info ? { n: window.__dowel.state.info.count, rms: window.__dowel.state.info.rms } : null,
  hud: document.querySelector('#selectionHud').innerText,
  toast: document.querySelector('#toast').textContent,
  loading: document.querySelector('#loadingText').textContent,
  loadingHidden: document.querySelector('#loading').classList.contains('hidden'),
})));
await page.close();
await browser.disconnect();
