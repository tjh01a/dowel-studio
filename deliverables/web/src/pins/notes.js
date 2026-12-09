/* 布点预览的「话术」（v2.17 阶段 4 第三刀：布点模块第二块）
 *
 * 这段 if/else 原来长在 main.js 的 updateAutoPreview() 里，是纯字符串逻辑，
 * 却因为和 innerHTML 写在一处而完全没法单测 —— 每加一种情况（薄壁、切面太小、
 * 兜底方案…）只能靠肉眼看界面对不对。
 *
 * 现在拆出来：输入一个「决定」（propose.js 的输出），输出 { cls, html }。
 * 规则：
 *   1. 只描述**已经发生的事实**（孔深多少、挪了几毫米、为什么不行），不承诺没算过的东西。
 *   2. 必须说清「下一步怎么办」：能调什么参数、该换什么模式。
 *   3. 失败时绝不画一根假销钉配一句「应该没问题」—— 说不行就明说不行。
 *   4. 任何来自数据/异常的文字都要 esc()，不许直接拼进 innerHTML。
 */

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const mm = (v) => (Number.isFinite(v) ? v.toFixed(1) : '—');

/**
 * @param {{planeMode:boolean, plan:object, moved:number, edge:string, off:boolean}} dec
 * @param {{params:object, clearFit?:boolean, cutMode?:string}} ctx
 * @returns {{cls:string, html:string}}
 */
export function previewNote(dec, ctx = {}) {
  const params = ctx.params || {};
  const plan = (dec && dec.plan) || { ok: false, reason: '接触面太小' };
  const moved = (dec && dec.moved) || 0;
  const off = !!(dec && dec.off);
  const edge = (dec && dec.edge) || 'center';
  const planeMode = !!(dec && dec.planeMode);

  if (!plan.ok) {
    if (planeMode) {
      return {
        cls: 'fit-note warn',
        html: `<span class="warn">这个切面上打不进去：${esc(plan.reason || '两件都咬不住')}</span><br>` +
          (plan.needSize
            ? `中心这一块是空腔，能打的位置在切面边上 —— 把「切面大小」调到 <b>${plan.needSize} mm</b> 以上就够得着了。`
            : `切面中心很可能落在空腔里（两件本来就是球窝/套筒结构，切一刀也补不出材料）。` +
              `试着调一下切面的大小 / 偏移 / 倾角，让切面正好切进两件的肉里；` +
              `或者先在建模软件里把接口封平 / 切开，再过来加销钉。`),
      };
    }
    return {
      cls: 'fit-note warn',
      html: `<span class="warn">自动位置不可用：${esc(plan.reason || '接触面太小')}</span><br>` +
        `把直径 / 深度改小，或切到「手动放置」自己点一个位置；` +
        `也可以挪一下模型或换一对零件再试。`,
    };
  }

  const hole = ` · 孔 Ø${(params.size + params.sizeTol).toFixed(2)}`;
  const depth = params.type === 'plug' ? ` · 孔深 A ${mm(plan.holeA)} mm` : ` · 孔深 A ${mm(plan.holeA)} / B ${mm(plan.holeB)}`;
  const len = ` · 销长 ${mm(plan.pegLen ?? plan.len)} mm`;

  if (planeMode) {
    return {
      cls: 'fit-note good',
      html: `平面切割：<b>销钉垂直于切面</b>` + hole + depth + len +
        (moved > 0.6
          ? `<br><span class="muted">锚点在切面上离接触中心 ${mm(moved)} mm —— 中心那一块是空腔，切面上打不到两件</span>`
          : '') +
        (plan.thinWall
          ? '<br><span class="warn">壁比较薄，壁厚余量已经收到 0.5 mm，装卸要轻</span>' : '') +
        (plan.limited
          ? `<br><span class="warn">孔深被材料限制，已自动收短（A ${mm(plan.holeA)} / B ${mm(plan.holeB)} mm）</span>` : ''),
    };
  }

  const where = off
    ? '兜底方案'
    : edge === 'center' ? '接触面中心'
      : edge === 'contact' ? `已挪到最近的配合点（离中心 ${mm(moved)} mm）`
        : `已外移 ${mm(moved)} mm`;

  return {
    cls: off ? 'fit-note warn' : 'fit-note good',
    html: `自动位置：<b>${where}</b>` + hole + depth + len +
      (off
        ? `<br><span class="warn">这根销钉没有穿过配合面，装上也不牢 —— 这个接口是弯的，自动找不到能穿过去的位置。` +
          `建议切到「手动放置」，在两件贴在一起的边上点一下；或换一对零件、减小直径再试。</span>`
        : (plan.limited
          ? `<br><span class="warn">${
              Math.min(plan.holeA, plan.holeB) < params.size * 0.7
                ? `这里的壁薄，销钉在两边咬得浅（${plan.holeA < plan.holeB ? 'A' : 'B'} 只有 ${Math.min(plan.holeA, plan.holeB).toFixed(1)} mm），装卸要轻`
                : '部分孔深受材料壁厚限制，已自动收短'
            }</span>`
          : '')) +
      (ctx.clearFit && ctx.cutMode !== 'plane'
        ? '<br><span class="muted">已按消除互嵌后的配合面试放</span>' : ''),
  };
}
