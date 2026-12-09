/* 多位置自动布点：在一堆候选落点里挑「散得最开」的 N 个（v2.25 阶段 6 第二刀）
 *
 * 为什么不是简单按面积算根数：接口常常是一圈窄边或一块弯面，面积看着够，
 * 但两个孔挨太近，孔壁之间只剩一层薄皮 —— 打进去两件都裂。
 * 所以这里只做一件事：**贪心最远点**（先取最靠中间的一个，之后每次取离已选点最远的），
 * 一旦最远也只能小于最小间距就停下，并把「为什么只放了这么多」原样交回去。
 *
 * 纯函数：不 import three、不碰 DOM，坐标用 {x,y,z}，可在 Node 里直接测。
 */

/** 欧氏距离（只用到 x/y/z）。 */
export function dist3(a, b) {
  const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * 最小间距：两颗销钉孔之间至少留多少材料。
 * 孔半径 r + 两侧各留一个壁厚壁（默认 1.2 mm，约两圈挤出线宽），再加一点余量。
 * @param {number} size 销钉直径 mm
 * @param {number} wall 孔边到孔边的净料厚 mm
 */
export function minGapFor(size, wall = 1.2) {
  const r = Math.max(0.2, size / 2);
  return 2 * r + Math.max(0.4, wall) + 0.4;
}

/**
 * 贪心最远点选位。
 * @param {{x:number,y:number,z:number}[]} points 候选点（一般是接触面采样点）
 * @param {{count?:number, minGap?:number, start?:{x,y,z}}} opts
 * @returns {{indexes:number[], minDist:number, reason:string}}
 *   reason 为空 = 要几根给几根；否则是「为什么少了」（给用户看的一句话）
 */
export function spreadPick(points, opts = {}) {
  const pts = Array.isArray(points) ? points.filter(p => p &&
    Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) : [];
  const count = Math.max(1, Math.min(8, Math.floor(opts.count || 1)));
  const minGap = Number.isFinite(opts.minGap) ? Math.max(0, opts.minGap) : 0;

  if (!pts.length) return { indexes: [], minDist: 0, reason: '接触面上没有可用的采样点' };
  /* 第一根：离「所有点的中间」最近 —— 贴着凸包边上的点做第一根容易顶到壳外 */
  let c = { x: 0, y: 0, z: 0 };
  for (const p of pts) { c.x += p.x; c.y += p.y; c.z += p.z; }
  c = { x: c.x / pts.length, y: c.y / pts.length, z: c.z / pts.length };
  let first = 0, best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const d = dist3(pts[i], c);
    if (d < best) { best = d; first = i; }
  }
  /* 给了 start（比如预览已经定在某个锚点）就以它为准，别让预览和结果各说一个位置 */
  if (opts.start) {
    let bs = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const d = dist3(pts[i], opts.start);
      if (d < bs) { bs = d; first = i; }
    }
  }

  const picked = [first];
  const nearest = pts.map(p => dist3(p, pts[first]));
  nearest[first] = -1;

  let minDist = Infinity;
  while (picked.length < count) {
    let bi = -1, bd = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      if (nearest[i] < 0) continue;
      if (nearest[i] > bd) { bd = nearest[i]; bi = i; }
    }
    if (bi < 0) break;
    if (bd < minGap) {
      return {
        indexes: picked,
        minDist: +Math.max(0, bd).toFixed(1),
        reason: `接口只够 ${picked.length} 根：再放一根间距只剩 ${Math.max(0, bd).toFixed(1)} mm，` +
                `至少要 ${minGap.toFixed(1)} mm`,
      };
    }
    picked.push(bi);
    minDist = Math.min(minDist, bd);
    for (let i = 0; i < pts.length; i++) {
      if (nearest[i] < 0) continue;
      const d = dist3(pts[i], pts[bi]);
      if (d < nearest[i]) nearest[i] = d;
    }
    nearest[bi] = -1;
  }

  /* 手里只有一根时「最小间距」没有意义，报 0 而不是 Infinity */
  const md = picked.length > 1 && Number.isFinite(minDist) ? +minDist.toFixed(1) : 0;
  const reason = picked.length < count ? `候选点只有 ${pts.length} 个，最多放 ${picked.length} 根` : '';
  return { indexes: picked, minDist: md, reason };
}

/** 已选点到所有点的「最远可用距离」＝还能再放一根的空间（结果卡文案用）。 */
export function roomLeft(points, indexes) {
  const sel = (indexes || []).map(i => points[i]).filter(Boolean);
  if (!sel.length) return 0;
  let best = 0;
  for (const p of points) {
    let d = Infinity;
    for (const q of sel) d = Math.min(d, dist3(p, q));
    best = Math.max(best, d);
  }
  return +best.toFixed(1);
}
