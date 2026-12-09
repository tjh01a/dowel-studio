/* 动效契约（v2.20.0 阶段 5 第一刀）
 *
 * 为什么要有这个文件：`style.css` 里散着 `.12s / .14s / .16s / .18s / .2s / .22s`，
 * 没人说得清哪个该是哪个 —— 改一个开关的过渡，很容易顺手把一个抽屉的节奏也带歪。
 * 计划书 §5 给了三档：步骤卡 160–220 ms、抽屉与遮罩 180–240 ms、选中态 100–160 ms。
 * 这里把三档写成一张冻结的表，CSS 用同名字的类，JS 用同名字的常量。
 *
 * 三条规矩（加任何新动效前先读）：
 *   1. 只动 opacity 与 transform，不动画 height / top / grid-template-columns
 *      —— 计划书原话「不动画高度，避免跳动」。布局动画在大模型上还会连带触发画布 resize。
 *   2. 只做进场，不做退场。旧卡片立即 display:none，新卡片淡入 —— 两张同时在场会让面板高度跳一下。
 *   3. reduced-motion 一律不加类，而不是「把时长设成 0」：
 *      真把时长压成 0 时 animationend 可能不触发，一旦有人把逻辑挂在动画结束上就会卡死。
 *      这里干脆不启动，动效永远是纯装饰。
 *
 * 本模块不读 state、不碰 DOM 结构，window / 元素都可注入 —— 能在 Node 里直接单测。
 */

/** 时长表（毫秒）。数值必须落在计划书 §5 给的区间内，`test_motion.mjs` 会逐个卡。 */
export const MOTION = Object.freeze({
  step: 180,      // 步骤卡进场（计划书 160–220）
  result: 180,    // 结果卡进场（同一步的收尾，跟着步骤卡走）
  drawer: 220,    // 导出抽屉滑入（计划书 180–240；style.css 的 .drawer 也是 .22s）
  backdrop: 200,  // 遮罩淡入（计划书 180–240；.drawer-backdrop 也是 .2s）
  toast: 180,     // 提示短淡入（计划书 160–220；.toast 也是 .18s）
  select: 160,    // 选中态（计划书 100–160；.segmented button 也是 .16s）
});

/** 缓动曲线，必须与 style.css 的 `--ease` 一致（测试会逐字符比对）。 */
export const EASING = 'cubic-bezier(.2, .7, .3, 1)';

/** 允许的动效种类。拼错就抛错 —— 静默不生效比报错更难查。 */
export const KINDS = Object.freeze(Object.keys(MOTION));

/**
 * 用户是否要求减少动效。
 * 没有 matchMedia（老浏览器 / Node / 测试假对象）时按「不动效」还是「动效」？
 * 选 false（即照常动效）：计划书的默认体验是有动效，只有用户明确要求减少才关。
 * @param {Window|object|null} win
 */
export function prefersReducedMotion(win) {
  try {
    if (!win || typeof win.matchMedia !== 'function') return false;
    const mm = win.matchMedia('(prefers-reduced-motion: reduce)');
    return !!(mm && mm.matches === true);
  } catch (e) {
    return false;   // matchMedia 抛错（某些沙箱）不能把整个界面带崩
  }
}

function className(kind) {
  if (!KINDS.includes(kind)) {
    throw new Error(`未知动效「${kind}」—— 可用的有：${KINDS.join(' / ')}`);
  }
  return `enter-${kind}`;
}

/**
 * 给元素加一次进场动效。动画结束（或超时兜底）自动摘掉类，元素回到静态样式。
 *
 * @param {Element|null} el
 * @param {'step'|'result'|'drawer'|'backdrop'|'toast'|'select'} kind
 * @param {{win?:object, animate?:boolean, onDone?:Function}} [opts]
 *   animate=false 可强制不动（测试与「静默模式」用）
 * @returns {boolean} 是否真的启动了动效
 */
export function enter(el, kind, opts = {}) {
  const cls = className(kind);              // 先校验：拼错立刻炸，不要走到一半才发现
  if (!el || !el.classList) return false;
  if (opts.animate === false) return false;

  const win = opts.win || (typeof window !== 'undefined' ? window : null);
  if (prefersReducedMotion(win)) return false;

  /* 同一元素连续触发（比如快速点两次步骤）时先摘再加重排，
     否则浏览器认为类没变、动画不会重播。 */
  el.classList.remove(cls);
  void el.offsetWidth;

  let done = false;
  let timer = 0;
  const finish = () => {
    if (done) return;
    done = true;
    el.classList.remove(cls);
    if (typeof el.removeEventListener === 'function') el.removeEventListener('animationend', onEnd);
    clearTimeout(timer);
    if (typeof opts.onDone === 'function') opts.onDone();
  };
  function onEnd(ev) {
    if (ev && ev.target && ev.target !== el) return;   // 子元素冒上来的不算
    finish();
  }

  el.classList.add(cls);
  if (typeof el.addEventListener === 'function') el.addEventListener('animationend', onEnd);
  timer = setTimeout(finish, MOTION[kind] + 80);   // 兜底：animationend 掉了也要收尾
  return true;
}
