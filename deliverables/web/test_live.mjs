import puppeteer from 'puppeteer-core';
const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900 });
const fails = [];
page.on('response', r => { if (r.status() >= 400) fails.push(r.status() + ' ' + r.url()); });
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300)); });
await page.goto('https://wbapp-mgjbcquo1xu2wviga9hzed.apps.workbuddy.host/?sharecode=ICP2DQMQSS', { waitUntil: 'domcontentloaded', timeout: 60000 });
await new Promise(r => setTimeout(r, 8000));
console.log('LIVE', await page.evaluate(() => ({
  title: document.title,
  dowel: !!window.__dowel,
  cookie: document.cookie,
  body: document.body.innerText.slice(0, 120),
})));
console.log('FAILS', fails.slice(0, 6));
await page.screenshot({ path: 'shots/14_live.png' });
await page.close(); await browser.disconnect();
