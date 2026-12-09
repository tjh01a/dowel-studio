/* 切割手势的几何工具（v2.18 阶段 4 第三刀：切割模块第一块）
 *
 * 这些函数原来散在 main.js 的「圈选 / 画圈」两段里，中间隔着几百行相机与 DOM 逻辑。
 * 它们本身跟界面无关：一堆屏幕点 → 一个圆；一堆笔迹点 → 抽稀后的笔迹；
 * 一个相机方向 → 一根合适的切面法线。搬到一起才能单测，也才看得清边界在哪。
 *
 * 一律**不改入参**：返回新数组 / 新向量。调用方原来靠原地修改（ring.strokes 的
 * pts 被 filter 掉一半），那种写法在出现第二个引用时会静默出错。
 */
import * as THREE from 'three';

/**
 * 最小覆盖圆（Badoiu–Clarkson 迭代近似，24 轮）。
 * 用途：用户在屏幕上随手画一圈，那圈不是正圆 —— 取「能盖住所有点的最小圆」当切面范围，
 * 比「外接矩形」更贴合手画意图，也比「取平均半径」稳（手抖的离群点不会把范围撑爆）。
 * @param {{x:number,y:number}[]} pts 至少 1 个点
 * @returns {{x:number,y:number,r:number}}
 */
export function minEnclosingCircle(pts) {
  let cx = 0, cy = 0;
  for (const p of pts) { cx += p.x; cy += p.y; }
  cx /= pts.length; cy /= pts.length;
  let r = 0;
  for (const p of pts) r = Math.max(r, Math.hypot(p.x - cx, p.y - cy));
  for (let it = 0; it < 24; it++) {
    let far = null, fd = -1;
    for (const p of pts) {
      const d = Math.hypot(p.x - cx, p.y - cy);
      if (d > fd) { fd = d; far = p; }
    }
    if (fd <= r + 1e-6) break;
    const t = (fd - r) / (2 * fd);
    cx += (far.x - cx) * t;
    cy += (far.y - cy) * t;
    r = 0;
    for (const p of pts) r = Math.max(r, Math.hypot(p.x - cx, p.y - cy));
  }
  return { x: cx, y: cy, r };
}

/**
 * 笔迹抽稀：把多笔点按全局顺序等距抽到 maxPoints 个，**首尾必留**。
 * 不抽稀的话，用户画十几秒就上千个点，每次重算切面都要重跑一遍 BVH 采样。
 * @param {{pts:any[]}[]} strokes
 * @param {number} maxPoints
 * @returns {{pts:any[]}[]} 新的 strokes（浅拷贝每一项，pts 是新数组）
 */
export function thinStrokes(strokes, maxPoints) {
  const cap = Math.max(2, maxPoints | 0);
  const total = strokes.reduce((n, s) => n + s.pts.length, 0);
  if (total <= cap) return strokes.map(s => ({ ...s, pts: s.pts.slice() }));

  const step = (total - 1) / (cap - 1);
  const keep = new Set([0, total - 1]);
  for (let i = 1; i < cap - 1; i++) keep.add(Math.round(i * step));

  let gi = 0;
  return strokes.map(s => ({ ...s, pts: s.pts.filter(() => keep.has(gi++)) }));
}

/** 竖直切面法线：水平且垂直于视线（相机 up 是 Z）。相机正俯视时退化，回落到 +X。 */
export function verticalNormal(camDir) {
  const n = new THREE.Vector3().crossVectors(camDir, new THREE.Vector3(0, 0, 1));
  if (n.lengthSq() < 1e-8) return new THREE.Vector3(1, 0, 0);
  return n.normalize();
}

/** 挑法线方向：让它背对观察者（与视线夹角更大），符合「翻转切面换边」的直觉。 */
export function pickSign(v, camDir) {
  const u = v.clone().normalize();
  return u.dot(camDir) > 0 ? u.negate() : u;
}
