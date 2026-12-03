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
await page.click('#btnStep3');
await new Promise(r => setTimeout(r, 500));

// 切到平面切割
await page.click('#cutGroup button[data-cut="plane"]');
await new Promise(r => setTimeout(r, 600));
console.log('CUT UI', await page.evaluate(() => ({
  mode: window.__dowel.state.cutMode,
  panelHidden: document.querySelector('#cutPanel').classList.contains('hidden'),
  size: document.querySelector('#cutSize').value,
  quad: (() => {
    const q = window.__dowel.state.parts[0].parent.children.find(o => o.geometry && o.geometry.type === 'PlaneGeometry' && o.material.color.getHex() === 0x54c8ff);
    return q ? { visible: q.visible, scale: [q.scale.x, q.scale.y] } : null;
  })(),
})));
await page.screenshot({ path: 'shots/60_cut_preview.png' });

// 微调：倾斜 + 大小
await page.evaluate(() => {
  window.__dowel.setCutParam('cutSize', 22);
  window.__dowel.setCutParam('cutTiltV', 12);
  window.__dowel.setCutParam('cutOffset', 0.6);
});
await new Promise(r => setTimeout(r, 500));
console.log('ADJUST', await page.evaluate(() => ({
  size: document.querySelector('#cutSizeVal').textContent,
  tiltV: document.querySelector('#cutTiltVVal').textContent,
  offset: document.querySelector('#cutOffsetVal').textContent,
})));
await page.screenshot({ path: 'shots/61_cut_adjust.png' });

// 生成
await page.click('#btnStep4');
await new Promise(r => setTimeout(r, 300));
const t0 = Date.now();
await page.evaluate(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 180000 });
console.log('GEN ms', Date.now() - t0);
await new Promise(r => setTimeout(r, 900));
console.log('RESULT', await page.evaluate(() => document.querySelector('#resultBody').innerText.replace(/\n/g, ' | ')));
await page.screenshot({ path: 'shots/62_cut_result.png' });

await page.click('#btnSection');
await new Promise(r => setTimeout(r, 800));
await page.screenshot({ path: 'shots/63_cut_section.png' });

await page.close();
await browser.disconnect();
