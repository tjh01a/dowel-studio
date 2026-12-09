/* 键盘焦点契约（v2.22.0 阶段 5 第三刀）
 *
 * 为什么要有这个文件：浮层（窄屏抽屉、导出抽屉、快捷键面板）盖上来之后，
 * 键盘用户按 Tab 会一路走到被盖住的画布和侧栏里 —— 眼睛看得见的地方，焦点却不在。
 * 这里只做两件事：算出「这个容器里现在真的能聚焦的东西」，以及把 Tab 圈在里面。
 *
 * 刻意不做的事：
 *   - 不监听 mousedown / 不做「点外面关闭」，那是各浮层自己的事；
 *   - 不管 aria，`aria-hidden` / `aria-expanded` 由调用方维护 —— 这里只碰焦点；
 *   - 抓不到可聚焦元素时**不**阻止 Tab（宁可让用户跑出去，也不要把人锁死在一个空容器里）。
 *
 * 依赖全部可注入（doc / root 都是参数），所以能在 Node 里用假对象把四种边界走一遍。
 */

/** 能聚焦的选择器。`:not([disabled])` 是必须的 —— 禁用的按钮不在 Tab 序列里。 */
export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * 元素现在是否可见（能不能被 Tab 到）。
 * 注意不能用 offsetParent 判断：position:fixed 的元素 offsetParent 恒为 null，
 * 而浮层恰恰都是 fixed —— 用它会得出「浮层里的按钮全都不可见」。
 * @param {Element} el
 */
export function isVisible(el) {
  if (!el || el.hidden === true) return false;
  /* 假对象（Node 测试）没有这两样，就当可见，别把测试逼着去 mock 一整套 DOM */
  if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false;
  if (typeof el.getClientRects !== 'function') return true;
  const d = el.ownerDocument;
  const w = d && d.defaultView;
  if (w && typeof w.getComputedStyle === 'function') {
    const s = w.getComputedStyle(el);
    /* 抽屉收起时是 visibility:hidden（不是 display:none）—— 布局还在，rect 照样有，
       所以这一条不能省，否则滑走的按钮还在 Tab 序列里。 */
    if (s && (s.visibility === 'hidden' || s.display === 'none')) return false;
  }
  return true;
}

/**
 * 容器里当前可聚焦的元素，按文档顺序。
 * @param {Element} root
 * @returns {Element[]}
 */
export function focusables(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isVisible);
}

/**
 * 把 Tab / Shift+Tab 圈在 root 里。返回 release()。
 *
 * @param {Element} root
 * @param {{doc?:Document, moveFocus?:boolean}} [opts]
 *   moveFocus=false：只圈焦点、不动当前焦点（跨断点重算时用，免得抢用户的焦点）
 * @returns {(restore?:boolean)=>void} release(restore=true) —— 默认把焦点还给打开前的元素
 */
export function trapFocus(root, opts = {}) {
  const doc = opts.doc || (typeof document !== 'undefined' ? document : null);
  const noop = () => {};
  if (!root || !doc || typeof doc.addEventListener !== 'function') return noop;

  const prev = doc.activeElement || null;
  let released = false;

  const onKey = (e) => {
    if (!e || e.key !== 'Tab') return;
    const list = focusables(root);
    /* 一个可聚焦的都没有：不拦。宁可让 Tab 跑出去，也不要让人卡在一个空浮层里。 */
    if (!list.length) return;
    const first = list[0];
    const last = list[list.length - 1];
    const active = doc.activeElement;
    const inside = !!(active && typeof root.contains === 'function' && root.contains(active));

    if (e.shiftKey) {
      if (!inside || active === first) { e.preventDefault(); last.focus(); }
    } else if (!inside || active === last) { e.preventDefault(); first.focus(); }
  };

  doc.addEventListener('keydown', onKey, true);

  if (opts.moveFocus !== false) {
    const list = focusables(root);
    if (list.length) {
      try { list[0].focus({ preventScroll: true }); } catch (e) { try { list[0].focus(); } catch (e2) {} }
    }
  }

  return function release(restore = true) {
    if (released) return;
    released = true;
    if (typeof doc.removeEventListener === 'function') doc.removeEventListener('keydown', onKey, true);
    if (restore && prev && typeof prev.focus === 'function') {
      try { prev.focus({ preventScroll: true }); } catch (e) { try { prev.focus(); } catch (e2) {} }
    }
  };
}
