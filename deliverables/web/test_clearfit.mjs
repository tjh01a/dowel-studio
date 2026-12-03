import puppeteer from 'puppeteer-core';

const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
await page.setCacheEnabled(false);
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300)); });

await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Downloads/hZm-Vyft11gS4Csri1dbK.fbx');
await page.waitForFunction(() => window.__dowel.state.parts.length >= 15, { timeout: 180000 });

await page.evaluate(() => {
  window.__dowel.selectByName('part_11');
  window.__dowel.selectByName('part_2', true);
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await new Promise(r => setTimeout(r, 500));
console.log('OVERLAP', await page.evaluate(() => window.__dowel.overlap));
console.log('INFO2', await page.evaluate(() => document.querySelector('#interfaceInfo').innerText.replace(/\n/g, ' | ')));
await page.screenshot({ path: 'shots/50_step2_overlap.png' });

await page.click('#btnStep3');
await new Promise(r => setTimeout(r, 500));
console.log('CLEARFIT', await page.evaluate(() => ({
  checked: document.querySelector('#clearFit').checked,
  clearance: document.querySelector('#clearance').value,
  side: document.querySelector('#carveSide').value,
})));
await page.screenshot({ path: 'shots/51_step3_clearfit.png' });

await page.click('#btnStep4');
await new Promise(r => setTimeout(r, 300));
const t0 = Date.now();
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 180000 });
console.log('GEN ms', Date.now() - t0);
await new Promise(r => setTimeout(r, 900));
console.log('RESULT', await page.evaluate(() => document.querySelector('#resultBody').innerText.replace(/\n/g, ' | ')));
console.log('EXPORT BTNS', await page.evaluate(() => {
  const a = document.querySelector('#btnExportFbx'), b = document.querySelector('#btnExport');
  return { fbx: a ? { disabled: a.disabled, inPanel: !!a.closest('#panel') } : null, zip: b ? b.disabled : null };
}));
await page.screenshot({ path: 'shots/52_result_cleared.png' });

// 剖面看配合
await page.click('#btnSection');
await new Promise(r => setTimeout(r, 800));
await page.screenshot({ path: 'shots/53_section_cleared.png' });

await page.close();
await browser.disconnect();
