/* 切割的「采纳阈值」与「该不该加大范围」（v2.18 阶段 4 第三刀：切割模块第二块）
 *
 * 这里放的全是**魔法数字的出处**。原来它们以裸数字的形式埋在 recomputeRing /
 * runRingPreview 的 if 里：
 *
 *   if (sec.radius >= 1 && sec.radius <= Math.max(radius * 8, 14)) …
 *   if (ref.radius <= radius * 1.35 && ref.radius >= fit.ringRadius * 0.8) …
 *   const nr = Math.min((chk.maxR2 || 0) * 1.15, ring.fit.ringRadius * 2.2);
 *
 * 每一个数字都有理由，但埋在 5000 行里就变成了「不知道谁定的、也不敢改」。
 * 抽出来 + 写清楚 + 加测试，才敢在以后调。
 */

/**
 * 截面修正算出来的半径能不能采纳。
 * 目的：截面里可能既有目标这一刀、也有旁边的躯干/底座 —— 半径突然变成 8 倍以上，
 * 说明这一刀把整件都框进去了，那不是用户想切的位置，宁可不用。
 * @param {number} secRadius    截面修正建议的半径
 * @param {number} baseRadius   画圈/摆刀算出来的半径（基准）
 * @returns {boolean}
 */
export function acceptSectionRadius(secRadius, baseRadius) {
  if (!(secRadius > 0) || !(baseRadius > 0)) return false;
  return secRadius >= 1 && secRadius <= Math.max(baseRadius * 8, 14);
}

/**
 * 「按真实截面再修一次」的结果能不能采纳。
 * 上界 1.35 倍：一刀只该比原计划大一点，大太多说明算到了别的结构上；
 * 下界 0.8 倍圈半径：比用户画的圈还小一大截，说明切面没切进肉里。
 */
export function acceptRefinedRadius(refRadius, baseRadius, ringRadius) {
  if (!(refRadius > 0) || !(baseRadius > 0) || !(ringRadius > 0)) return false;
  return refRadius <= baseRadius * 1.35 && refRadius >= ringRadius * 0.8;
}

/**
 * 斜着切的法线要不要按截面扳正：只有截面法线与当前法线同向才采纳
 * （反向说明是切面的另一面，扳过去会把切刀翻个面）。
 */
export function adoptSectionNormal(secNormal, normal) {
  return !!(secNormal && normal && secNormal.dot(normal) > 0);
}

/**
 * 没切断、且截面比圆盘大时，建议把切刀范围加大一次。
 * 规则：按截面最远点 ×1.15，但不超过圈半径的 2.2 倍（再大就把整件切没了）；
 * 比当前半径大不到 5% 就别动（免得来回抖）。
 * @param {{preview?:object, check?:object, ringRadius?:number, currentRadius?:number}} ctx
 * @returns {number|null} 新半径；null = 不需要/不该加大
 */
export function suggestGrowRadius({ preview, check, ringRadius, currentRadius } = {}) {
  if (!preview || !preview.ok || preview.separated) return null;
  if (!check || !check.sectionBigger) return null;
  if (!(ringRadius > 0) || !(currentRadius > 0)) return null;
  const nr = Math.min((check.maxR2 || 0) * 1.15, ringRadius * 2.2);
  if (!(nr > currentRadius * 1.05)) return null;
  return nr;
}
