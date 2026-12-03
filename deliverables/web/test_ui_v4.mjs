import puppeteer from 'puppeteer-core';
import fs from 'fs';

const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
await page.setCacheEnabled(false);
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300)); });

await page.goto('http://127.0.0.1:8123/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 30000 });
console.log('fitNote:', await page.evaluate(() => document.querySelector('#fitNote').innerText));

await (await page.$('#fileInput')).uploadFile(
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_11.stl',
  'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/part_2.stl'
);
await page.waitForFunction(() => window.__dowel.state.parts.length >= 2, { timeout: 120000 });
await page.evaluate(() => {
  window.__dowel.selectByName('part_11');
  window.__dowel.selectByName('part_2', true);
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });

// 手动模式
await page.click('#placeGroup button[data-place="manual"]');
await new Promise(r => setTimeout(r, 700));
console.log('MODE', await page.evaluate(() => window.__dowel.hoverInfo));
console.log('FIT', await page.evaluate(() => document.querySelector('#fitNote').innerText.replace(/\n/g, ' | ')));

// 悬停
const pt = await page.evaluate(() => window.__dowel.screenOfContact());
await page.mouse.move(pt.x, pt.y);
await new Promise(r => setTimeout(r, 500));
console.log('HOVER', await page.evaluate(() => ({
  ghost: window.__dowel.hoverInfo.ghost,
  visible: window.__dowel.hoverInfo.visible,
  plan: (() => { const p = window.__dowel.planAtUV(0, 0); return p && p.ok ? { holeA: +p.holeA.toFixed(2), holeB: +p.holeB.toFixed(2), len: +p.len.toFixed(2) } : p; })(),
})));
await page.screenshot({ path: 'shots/20_hover_v4.png' });

// 放两根
await page.evaluate(() => { window.__dowel.addManualAtUV(0, 2.4); window.__dowel.addManualAtUV(0, -2.4); });
await new Promise(r => setTimeout(r, 400));
console.log('PLACED', await page.evaluate(() => ({
  pegs: window.__dowel.state.manual.length,
  markers: window.__dowel.state.markers.length,
  rings: window.__dowel.state.rings.length,
  toast: document.querySelector('#toast').textContent,
})));
await page.screenshot({ path: 'shots/21_placed_v4.png' });

// 生成
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 120000 });
await new Promise(r => setTimeout(r, 900));
console.log('RESULT', await page.evaluate(() => ({
  stats: window.__dowel.state.history[0].positions.length,
  dowels: window.__dowel.state.dowels.length,
  result: document.querySelector('#resultBody').innerText.replace(/\n/g, ' | '),
})));
await page.screenshot({ path: 'shots/22_result_v4.png' });

// 生成后默认：隔离 + 透视 + 分离
await new Promise(r => setTimeout(r, 800));
console.log('AFTER', await page.evaluate(() => ({ xray: window.__dowel.state.xray, exploded: window.__dowel.state.exploded, visible: window.__dowel.hoverInfo.visible })));
await page.screenshot({ path: 'shots/23_after_v4.png' });
// 剖面
await page.click('#btnSection');
await new Promise(r => setTimeout(r, 800));
await page.screenshot({ path: 'shots/24_section_v4.png' });

await page.close();
await browser.disconnect();
