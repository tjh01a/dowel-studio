/* 自动布点的「决策」（v2.17 阶段 4 第三刀：布点模块第一块）
 *
 * 这段逻辑原来长在 main.js 的 updateAutoPreview() 里，和 Three.js 画销钉、
 * 拼 innerHTML 的代码缠在一起 —— 想验证「这对零件会自动把销钉放在哪」只能开浏览器。
 *
 * 现在把它单独拎出来：输入是「两件 + 接口信息 + 参数」，输出是一个决定
 * （点在哪、用哪根轴、为什么是这个位置、失败原因），**不建 Mesh、不碰 DOM**。
 *
 * 优先级顺序（v2.8 起逐步收紧，别随手改）：
 *   平面切割模式 → 只认切面（placePegsOnCutPlane），和 generate() 同一个函数，
 *                  保证「预览的那根 = 生成的那根」；
 *   普通模式     → 接触面中心 → 退到最近的真实接触点 → 由内向外找 → 兜底方案（明确标 off）。
 *
 * 换位置的原则：宁可报「找不到」并说清原因，也不给一根不穿过配合面的销钉。
 */
import { bvhOf, cutNormal, placePegs, planPegAt, planPegOnSurface, placePegsOnCutPlane } from '../geom.js';

/**
 * @param {object} ctx
 * @param {THREE.Mesh} ctx.a         挖孔件（红）
 * @param {THREE.Mesh} ctx.b         配合件（蓝）
 * @param {object} ctx.info          analyzeContact() 的结果
 * @param {object} ctx.params        布点参数（size / depth / sizeTol / depthTol / cutOffset …）
 * @param {string} ctx.cutMode       'none' | 'plane' | …
 * @returns {{
 *   planeMode: boolean, n: THREE.Vector3,
 *   point: THREE.Vector3|null, plan: object,
 *   moved: number, edge: string, off: boolean
 * }}
 *   plan.ok=false 时 plan.reason 一定有值（界面据此说原因）。
 */
export function proposeAutoPeg({ a, b, info, params, cutMode }) {
  const n = cutNormal(info, params);
  const bvhA = bvhOf(a), bvhB = bvhOf(b);

  const planeMode = cutMode === 'plane';
  const cutD = planeMode
    ? info.center.clone().addScaledVector(info.normal, params.cutOffset || 0).dot(n)
    : 0;

  let point = null, plan = null, moved = 0, edge = 'center', off = false;

  if (planeMode) {
    const hint = {};
    const found = placePegsOnCutPlane(bvhA, bvhB, info, n, cutD, params, hint);
    if (found) {
      point = found.p.clone();
      plan = found;
      moved = point.distanceTo(info.center);
      edge = 'plane';
    } else {
      plan = { ok: false, reason: '这个切面上两件都咬不住', needSize: hint.needSize || null };
    }
  } else {
    const arr = placePegs(a, b, info, params.size, params.depth, 1,
      { sizeTol: params.sizeTol, depthTol: params.depthTol });
    if (arr.length) {
      point = arr[0].p.clone();
      edge = arr[0].edge || 'center';
      off = !!arr[0].offSurface;
      moved = point.distanceTo(info.center);
      plan = off
        ? planPegAt(bvhA, bvhB, point, arr[0].n || n, info.u, info.v, params)
        : planPegOnSurface(bvhA, bvhB, point, params, { fallback: arr[0].n || n });
    }
  }
  if (!plan) plan = { ok: false, reason: '接触面太小' };

  return { planeMode, n, point, plan, moved, edge, off };
}

/** 预览用的那一根记进 state.autoPlan，生成时直接照它来（「预览 = 生成」）。 */
export function previewPlanOf(dec, params) {
  if (!dec || !dec.plan || !dec.plan.ok || !dec.point) return null;
  const ax = dec.plan.axis || dec.n;
  return {
    p: dec.point.clone(),
    n: ax.clone(),
    size: params.size,
    depth: params.depth,
    offSurface: dec.off,
  };
}
