import puppeteer from 'puppeteer-core';
import fs from 'fs';

const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
await page.setCacheEnabled(false);
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300)); });

await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel);
const t0 = Date.now();
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Downloads/hZm-Vyft11gS4Csri1dbK.fbx');
await page.waitForFunction(() => window.__dowel.state.parts.length >= 15, { timeout: 180000 });
console.log('load ms', Date.now() - t0, 'parts', await page.evaluate(() => window.__dowel.state.parts.length));

// 肩：part_11 <-> part_2
await page.evaluate(() => {
  window.__dowel.selectByName('part_11');
  window.__dowel.selectByName('part_2', true);
  document.querySelector('#size').value = '2.0';
  document.querySelector('#sizeTol').value = '0.20';
  document.querySelector('#depth').value = '4';
  document.querySelector('#depthTol').value = '0.10';
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await page.click('#placeGroup button[data-place="manual"]');
await new Promise(r => setTimeout(r, 800));
console.log('MODE', await page.evaluate(() => window.__dowel.hoverInfo));
console.log('FIT', await page.evaluate(() => document.querySelector('#fitNote').innerText.replace(/\n/g, ' | ')));
await page.screenshot({ path: 'shots/30_fbx_manual.png' });

const pt = await page.evaluate(() => window.__dowel.screenOfContact());
await page.mouse.move(pt.x, pt.y);
await new Promise(r => setTimeout(r, 500));
console.log('HOVER', await page.evaluate(() => window.__dowel.hoverInfo));
await page.screenshot({ path: 'shots/31_fbx_hover.png' });

await page.evaluate(() => { window.__dowel.addManualAtUV(2.6, 0); window.__dowel.addManualAtUV(-2.6, 0); });
await new Promise(r => setTimeout(r, 400));
console.log('PLACED', await page.evaluate(() => ({
  pegs: window.__dowel.state.manual.length,
  rings: window.__dowel.state.rings.length,
  toast: document.querySelector('#toast').textContent,
})));
await page.screenshot({ path: 'shots/32_fbx_placed.png' });

await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 180000 });
await new Promise(r => setTimeout(r, 900));
console.log('J1', await page.evaluate(() => ({
  stats: window.__dowel.state.history[0].positions.length,
  dowels: window.__dowel.state.dowels.length,
  result: document.querySelector('#resultBody').innerText.replace(/\n/g, ' | ').slice(0, 260),
})));
await page.screenshot({ path: 'shots/33_fbx_result.png' });

// 剖面
await page.click('#btnSection');
await new Promise(r => setTimeout(r, 800));
await page.screenshot({ path: 'shots/34_fbx_section.png' });
await page.click('#btnSection');

// 第二关节：肘 part_14 <-> part_13
await page.evaluate(() => {
  window.__dowel.selectByName('part_14');
  window.__dowel.selectByName('part_13', true);
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await page.evaluate(() => {
  document.querySelector('#placeGroup button[data-place="auto"]').click();
  document.querySelector('#count').value = '1';
});
await new Promise(r => setTimeout(r, 400));
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 2, { timeout: 180000 });
await new Promise(r => setTimeout(r, 700));
console.log('J2', await page.evaluate(() => ({
  history: window.__dowel.state.history.length,
  dowels: window.__dowel.state.dowels.length,
  list: document.querySelector('#historyList').innerText.replace(/\n/g, ' | '),
})));
await page.screenshot({ path: 'shots/35_fbx_two_joints.png' });

// 导出
await page.evaluate(() => { document.querySelector('#exportScope').value = 'changed'; });
const out = await page.evaluate(async () => {
  const fbx = await window.__dowel.buildFBX();
  const zip = await window.__dowel.buildZip();
  return { fbxMB: +(fbx.size / 1048576).toFixed(1), zipMB: +(zip.size / 1048576).toFixed(1) };
});
console.log('EXPORT', out);

await page.close();
await browser.disconnect();
