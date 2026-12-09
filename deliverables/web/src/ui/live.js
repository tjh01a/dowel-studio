/* 读屏播报（v2.22.0 阶段 5 第三刀）
 *
 * 为什么不用现成的 `#toast`：它身上有 role="status" aria-live="polite"，
 * 但它在 `.hidden` 时是 display:none —— 元素不在无障碍树里，
 * 往里面写文字，多数读屏软件**不会**播报（写文字发生在显示之前）。
 *
 * 所以这里有两个常驻、视觉隐藏（.sr-only）的播报区：
 *   #livePolite   —— 普通提示（默认），不打断用户正在听的东西
 *   #liveAssertive —— 报错 / 失败，立刻插播
 * 同一个区域连续写同一句话时先清空再写，否则读屏认为内容没变、不播。
 */

export const LIVE_IDS = Object.freeze({ polite: 'livePolite', urgent: 'liveAssertive' });

/**
 * 播报一句话。
 * @param {string} text
 * @param {{urgent?:boolean, doc?:Document}} [opts]
 * @returns {boolean} 是否真的写进去了（没有播报区 / 空文本 → false，不崩）
 */
export function announce(text, opts = {}) {
  const msg = (text == null ? '' : String(text)).trim();
  if (!msg) return false;
  const doc = opts.doc || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.getElementById !== 'function') return false;
  const el = doc.getElementById(opts.urgent ? LIVE_IDS.urgent : LIVE_IDS.polite);
  if (!el) return false;
  /* 先清空：重复的同一句要重新播，必须让 DOM 真的变化一次 */
  el.textContent = '';
  el.textContent = msg;
  return true;
}
