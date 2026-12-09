/* 统一的 Edge 无头启动器（v2.12 修复「Edge 无头起不来 Code: 0」）
 *
 * 根因：Edge 156 起 msedge.exe 变成「启动器」——它把浏览器交给一个子进程后，
 *       自己立刻以退出码 0 退出。puppeteer 的 launch() 只监视它 spawn 的那个进程，
 *       一看到退出就报 `Failed to launch the browser process: Code: 0`（stderr 空）。
 *       实测证据：手动起 msedge.exe --remote-debugging-port=9333 → 启动器已退出，
 *       但 9333 端口有子进程在听，/json/version 返回 Edg/156.0.4314.50 正常。
 *       另外此时 Edge 不再写 user-data-dir\DevToolsActivePort，所以「等端口文件」的方案也不成立。
 *
 * 修法：不 launch，改成「自己起 Edge → 轮询 /json/version → puppeteer.connect()」。
 * 用法和原来一模一样（替换 import 即可）：`import puppeteer from './edge_launch.mjs';`
 */
import realPuppeteer from 'puppeteer-core';
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';

const EDGE_PATHS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
];
const EDGE = (process.env.DOWEL_EDGE || EDGE_PATHS.find(p => { try { return fs.existsSync(p); } catch (e) { return false; } }));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

/* 只杀「本次测试自己起的」Edge：按 user-data-dir 这串唯一标记匹配，绝不动用户正常打开的 Edge。
   用 execFileSync 传参数数组，避开 PowerShell 层层引号的坑。 */
function killByProfile(mark) {
  if (!mark) return;
  const ps = `$p = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'"; ` +
    `$p | Where-Object { $_.CommandLine -like '*${mark}*' } | ` +
    `ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'ignore', timeout: 20000 });
  } catch (e) { /* 清理失败不影响测试结论 */ }
}

/* 活着的测试实例标记：无论测试是正常结束、报错退出还是 process.exit()，
   都要把对应 Edge 进程收掉，否则会越积越多（实测积到 468 个 / 26 GB 后新实例全起不来）。 */
const LIVE = new Set();
let sweepInstalled = false;
function installSweep() {
  if (sweepInstalled) return;
  sweepInstalled = true;
  const sweep = () => { for (const m of LIVE) killByProfile(m); LIVE.clear(); };
  process.on('exit', sweep);
  process.on('SIGINT', () => { sweep(); process.exit(130); });
  process.on('SIGTERM', () => { sweep(); process.exit(143); });
  process.on('uncaughtException', (e) => { sweep(); console.error(e); process.exit(1); });
}

async function launchEdge(opts = {}) {
  if (!EDGE) throw new Error('找不到 msedge.exe，可用环境变量 DOWEL_EDGE 指定路径');
  installSweep();
  const port = await freePort();
  const mark = `dowel-e2e-${process.pid}-${port}`;
  const ud = opts.userDataDir ? `${opts.userDataDir}-${port}` : `C:/Windows/Temp/${mark}`;
  try { fs.rmSync(ud, { recursive: true, force: true }); } catch (e) {}
  LIVE.add(mark);

  const args = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${ud}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    ...(opts.args || []),
    'about:blank',
  ];
  const child = spawn(EDGE, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();

  const t0 = Date.now();
  let info = null;
  while (Date.now() - t0 < 30000) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) { info = await r.json(); break; }
    } catch (e) { /* 还没起来 */ }
    await sleep(150);
  }
  if (!info) {
    killByProfile(mark);
    throw new Error(`Edge 无头 30 s 内没起来（端口 ${port} 无响应）；可以先看看是不是有残留的 msedge 进程把资源吃光了`);
  }

  const browser = await realPuppeteer.connect({
    browserURL: `http://127.0.0.1:${port}`,
    defaultViewport: opts.defaultViewport || { width: 1440, height: 900 },
    /* v2.12：puppeteer 默认 protocolTimeout 180 s，而「15 件 / 253 万面」那条 e2e
       在机器负载高时单次 evaluate 就能超过 180 s，报 `Runtime.callFunctionOn timed out`
       （看着像测试挂了，其实只是慢）。这里统一放宽，可用环境变量覆盖。 */
    protocolTimeout: Number(process.env.DOWEL_PROTOCOL_TIMEOUT || 900000),
  });
  /* connect() 拿到的 Browser 没有 kill 能力，补一个：断开 + 按 profile 标记清进程 */
  const origClose = browser.close.bind(browser);
  browser.close = async () => {
    try { await origClose(); } catch (e) { /* 忽略 */ }
    await sleep(120);
    killByProfile(mark);
    LIVE.delete(mark);
    climaxTry(() => fs.rmSync(ud, { recursive: true, force: true }));
  };
  browser.__edge = { port, version: info.Browser, userDataDir: ud };
  return browser;
}

function climaxTry(fn) { try { fn(); } catch (e) { /* 忽略 */ } }

/* 默认导出伪装成 puppeteer：只把 launch 换掉，其余（connect/KeyInput/…）原样透传，
   这样所有已有测试只要换一行 import 就能用 */
export default { ...realPuppeteer, launch: launchEdge };
export { launchEdge };

