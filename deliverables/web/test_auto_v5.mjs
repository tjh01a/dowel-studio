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

// 自动布点：肩 part_2 <-> part_14，三角形状（之前报错的那组）
await page.evaluate(() => {
  window.__dowel.selectByName('part_2');
  window.__dowel.selectByName('part_14', true);
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await page.click('#btnStep3');
await new Promise(r => setTimeout(r, 300));
await page.select('#shape', 'triangle');
await page.click('#placeGroup button[data-place="auto"]');
await new Promise(r => setTimeout(r, 300));
console.log('BTN4', await page.evaluate(() => document.querySelector('#btnStep4').disabled));
await page.click('#btnStep4');
await new Promise(r => setTimeout(r, 300));
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 180000 });
await new Promise(r => setTimeout(r, 800));
console.log('AUTO', await page.evaluate(() => ({
  pegs: window.__dowel.state.history[0].positions.length,
  stats: window.__dowel.state.history[0].positions.length,
  result: document.querySelector('#resultBody').innerText.replace(/\n/g, ' | ').slice(0, 200),
  toast: document.querySelector('#toast').textContent,
})));
await page.screenshot({ path: 'shots/47_auto_triangle.png' });

// 第二个关节：肘，自动
await page.click('#btnNextJoint');
await new Promise(r => setTimeout(r, 500));
await page.evaluate(() => {
  window.__dowel.selectByName('part_14');
  window.__dowel.selectByName('part_13', true);
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await page.click('#btnStep3');
await new Promise(r => setTimeout(r, 300));
await page.select('#shape', 'circle');
await page.click('#btnStep4');
await new Promise(r => setTimeout(r, 300));
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 2, { timeout: 180000 });
await new Promise(r => setTimeout(r, 700));
console.log('J2', await page.evaluate(() => ({
  history: window.__dowel.state.history.length,
  dowels: window.__dowel.state.dowels.length,
  list: document.querySelector('#historyList').innerText.replace(/\n/g, ' | '),
})));
await page.screenshot({ path: 'shots/48_two_auto.png' });

// 导出
await page.evaluate(() => { document.querySelector('#exportScope').value = 'changed'; });
console.log('EXPORT', await page.evaluate(async () => {
  const f = await window.__dowel.buildFBX();
  const z = await window.__dowel.buildZip();
  return { fbxMB: +(f.size / 1048576).toFixed(1), zipMB: +(z.size / 1048576).toFixed(1) };
}));

await page.close();
await browser.disconnect();
