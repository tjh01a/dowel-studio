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
const steps = () => page.evaluate(() => ({
  ...window.__dowel.stepInfo,
  step2Disabled: document.querySelector('#stepper .step[data-step="2"]').disabled,
  step3Disabled: document.querySelector('#stepper .step[data-step="3"]').disabled,
  step4Disabled: document.querySelector('#stepper .step[data-step="4"]').disabled,
  visibleCards: [...document.querySelectorAll('.step-card')].filter(c => !c.classList.contains('hidden')).map(c => c.dataset.for),
  btn3: document.querySelector('#btnStep3').disabled,
  btn4: document.querySelector('#btnStep4').disabled,
}));
console.log('STEP1', await steps());
await page.screenshot({ path: 'shots/40_step1.png' });

// 第 1 步：导入
await (await page.$('#fileInput')).uploadFile('C:/Users/10104/Downloads/hZm-Vyft11gS4Csri1dbK.fbx');
await page.waitForFunction(() => window.__dowel.state.parts.length >= 15, { timeout: 180000 });
await new Promise(r => setTimeout(r, 800));
console.log('AFTER LOAD', await steps());
console.log('XRAY', await page.evaluate(() => ({ xray: window.__dowel.state.xray, xrayPref: window.__dowel.state.xrayPref })));
await page.screenshot({ path: 'shots/41_step2.png' });

// 第 2 步：选关节（用户报错的那一对 part_2 <-> part_14）
await page.evaluate(() => {
  window.__dowel.selectByName('part_2');
  window.__dowel.selectByName('part_14', true);
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await new Promise(r => setTimeout(r, 400));
console.log('AFTER SELECT', await steps());
console.log('INFO', await page.evaluate(() => {
  const i = window.__dowel.state.info;
  return { n: i.count, rms: +i.rms.toFixed(2), area: +i.area.toFixed(0) };
}));

// 第 3 步
await page.click('#btnStep3');
await new Promise(r => setTimeout(r, 600));
console.log('STEP3', await steps());
console.log('FIT', await page.evaluate(() => document.querySelector('#fitNote').innerText.replace(/\n/g, ' | ')));

// 六边形 + 手动放置，验证预览形状
await page.select('#shape', 'hex');
await page.click('#placeGroup button[data-place="manual"]');
await new Promise(r => setTimeout(r, 800));
const pt = await page.evaluate(() => window.__dowel.screenOfContact());
await page.mouse.move(pt.x, pt.y);
await new Promise(r => setTimeout(r, 500));
console.log('GHOST', await page.evaluate(() => {
  const g = window.__dowel.state.parts[0].parent.children.find(o => o.material && o.material.color && o.material.color.getHex() === 0x3fb950);
  return { visible: g ? g.visible : null, seg: g ? g.geometry.parameters.radialSegments : null, scale: g ? [g.scale.x, g.scale.y, g.scale.z].map(v => +v.toFixed(2)) : null };
}));
await page.screenshot({ path: 'shots/42_hex_hover.png' });

await page.evaluate(() => { window.__dowel.addManualAtUV(1.6, 1.2); window.__dowel.addManualAtUV(-1.6, -1.2); });
await new Promise(r => setTimeout(r, 400));
console.log('MARKERS', await page.evaluate(() => ({
  pegs: window.__dowel.state.manual.length,
  segs: window.__dowel.state.markers.map(m => m.geometry.parameters.radialSegments),
  toast: document.querySelector('#toast').textContent,
})));
await page.screenshot({ path: 'shots/43_hex_placed.png' });

// 保存布点（先验证 JSON 内容，再点按钮）
const client = await page.createCDPSession();
await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/downloads', eventsEnabled: true });
await page.click('#btnSavePlan');
await new Promise(r => setTimeout(r, 1200));
console.log('PLAN', JSON.stringify(await page.evaluate(() => window.__dowel.buildPlan())).slice(0, 400));

// 第 4 步
await page.click('#btnStep4');
await new Promise(r => setTimeout(r, 500));
console.log('STEP4', await steps());
await page.screenshot({ path: 'shots/44_step4.png' });

await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 180000 });
await new Promise(r => setTimeout(r, 900));
console.log('DONE', await page.evaluate(() => ({
  dowels: window.__dowel.state.dowels.length,
  nextJoint: !document.querySelector('#btnNextJoint').classList.contains('hidden'),
  result: document.querySelector('#resultBody').innerText.replace(/\n/g, ' | ').slice(0, 220),
  toast: document.querySelector('#toast').textContent,
})));
await page.screenshot({ path: 'shots/45_result.png' });

// 回到第 2 步做下一个关节
await page.click('#btnNextJoint');
await new Promise(r => setTimeout(r, 600));
console.log('BACK TO 2', await steps());
console.log('HISTORY', await page.evaluate(() => document.querySelector('#historyCount').innerText));
await page.screenshot({ path: 'shots/46_back_step2.png' });

await page.close();
await browser.disconnect();
