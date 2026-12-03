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

// 关节 1：肘 part_14 <-> part_13
await page.evaluate(() => {
  window.__dowel.selectByName('part_14');
  window.__dowel.selectByName('part_13', true);
  document.querySelector('#typeGroup button[data-type="dowel"]').click();
  document.querySelector('#size').value = '2.2';
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 120000 });
console.log('J1', await page.evaluate(() => ({
  hist: window.__dowel.state.history.length,
  pegs: window.__dowel.state.history[0].positions.length,
  dowels: window.__dowel.state.dowels.length,
})));

// 关节 2：肩 part_14 <-> part_2
await page.evaluate(() => {
  window.__dowel.selectByName('part_14');
  window.__dowel.selectByName('part_2', true);
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
console.log('AFTER SELECT B', await page.evaluate(() => ({ a: window.__dowel.state.a?.name, b: window.__dowel.state.b?.name })));
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 2, { timeout: 120000 });
console.log('J2', await page.evaluate(() => ({
  hist: window.__dowel.state.history.length,
  pegs: window.__dowel.state.history.map(h => h.positions.length),
  dowels: window.__dowel.state.dowels.length,
  tris14: window.__dowel.state.history[1].a.geometry.index.count / 3,
  changed: (() => { const s = new Set(); for (const h of window.__dowel.state.history) { s.add(h.a.name); s.add(h.b.name); } return [...s]; })(),
  histText: document.querySelector('#historyList').innerText.replace(/\n/g, ' | '),
})));
await page.screenshot({ path: 'shots/11_multi_joint.png' });

// 导出修改件 FBX
await page.evaluate(() => { document.querySelector('#exportScope').value = 'changed'; });
const fbx = await page.evaluate(async () => {
  const blob = await window.__dowel.buildFBX();
  return { size: blob.size };
});
console.log('FBX changed', fbx);

// 撤销第二组
await page.click('#btnUndo');
await new Promise(r => setTimeout(r, 800));
console.log('UNDO', await page.evaluate(() => ({
  hist: window.__dowel.state.history.length,
  dowels: window.__dowel.state.dowels.length,
  histText: document.querySelector('#historyList').innerText.replace(/\n/g, ' | '),
})));
await page.screenshot({ path: 'shots/12_undo_one.png' });
await page.close(); await browser.disconnect();
