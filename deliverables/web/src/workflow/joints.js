/* 关节历史栈（v2.19 阶段 4 第三刀：历史模块）
 *
 * 这段逻辑原来是 `main.js` 里散着的七个函数与六行手抄：谁 push、谁 pop、撤销时
 * 哪个几何该释放、哪一段要连带回退。它们本身都不长，但**错一次的代价是把用户的模型删掉**：
 *
 *   - 释放早了 → 零件变空壳，下一次布尔直接 `Cannot pass deleted object`（v2.12 踩过，堆栈指向几何内核，真凶在几百行外）
 *   - 释放晚了 → 每个关节留一份快照在显存里，十组下来几百 MB
 *   - 顺序错了 → 撤销第 2 组时把第 1 组的成果当垃圾删掉，再撤第 1 组就崩
 *   - 忘了连带 → 只回退当前这一对，后面组的销钉还插在已经不存在的孔里
 *
 * 所以这里**只做决策，不做释放**：
 *   `planRestore(h)` 告诉你「该释放哪几份、该把哪个零件换回哪一份」，
 *   真正调 `.dispose()` 的永远是 `main.js` 的 `restoreGroup`。
 * 本模块不 import three、不碰 DOM、不读 state —— 一行 `.dispose()` 都没有，
 * 物理上排除「决策顺手把东西删了」。
 *
 * 栈的契约（改动前先读这五条）：
 *   C1 同一对零件最多一组记录（doGenerate 生成前先回退同一对）
 *   C2 回退一律从栈顶往下，不许跳过中间（跳过 = 幽灵记录）
 *   C3 决策与释放分离（本文件零 dispose）
 *   C4 快照是「撤销要恢复的那一份」，释放时必须用 `!==` 比过身份，绝不能删掉恢复目标
 *   C5 一起让位的零件（extras）与 A/B 同等级：它的 oldGeo 也是快照，换模型时一起释放
 */

/* ---------------------------------------------------------------- 记录 */

/**
 * 建一条关节记录。字段顺序冻结（测试对着拍），别随手加字段——
 * 多一个字段就多一份「换模型时忘了释放」的可能；真要加，先想清楚谁释放它。
 * @returns {{a,b,oldA,oldB,dowels,extras,params,positions,placeMode}}
 */
export function makeJoint({ a, b, oldA, oldB, dowels = [], extras = [], params = null, positions = [], placeMode = 'auto',
  id = '', status = 'warn', issues = [], createdAt = 0, disabled = false }) {
  /* v2.24：id/status/issues/createdAt/disabled 是「给人看」的元数据，不参与撤销
     （撤销只认 a/b/oldA/oldB/dowels/extras 这些几何）；放在最后，前面字段顺序不变。 */
  return { a, b, oldA, oldB, dowels, extras, params, positions, placeMode,
           id, status, issues: issues.slice(), createdAt, disabled };
}

/** 全部关节一共打了多少根销钉（结果卡与历史面板都读它）。 */
export function totalPegs(history) {
  let n = 0;
  for (const h of (history || [])) n += (h.positions ? h.positions.length : 0);
  return n;
}

/**
 * 栈里最后一组的销钉位置 = 界面上的「上次布点」。
 * 返回的是记录里那个数组本身（不复制）——历史上就是共享引用，改了会一起变，别在外面改它。
 */
export function lastPositions(history) {
  if (!history || !history.length) return [];
  const h = history[history.length - 1];
  return (h && h.positions) || [];
}

/** 这一组里跟着一起让位的零件数（结果文案「＋N 件让位」用）。 */
export function extraCount(h) {
  return (h && h.extras ? h.extras.length : 0);
}

/* ---------------------------------------------------------------- 栈操作 */

/**
 * 找这一对在栈里的位置。**从栈顶往下找**：正常情况下同对唯一（C1），
 * 万一因为某条异常路径塞进了重复记录，也该认最新的那一条。
 * @returns {number} 下标；没有则 -1
 */
export function findPairIndex(history, a, b) {
  if (!history) return -1;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].a === a && history[i].b === b) return i;
  }
  return -1;
}

/**
 * 回退到第 idx 组之前（idx 这一组及其后全部弹出）。
 * @returns {{removed: object[], extra: number, ok: boolean}} removed 从栈顶往下的顺序
 */
export function rollbackTo(history, idx) {
  if (!history || !Number.isInteger(idx) || idx < 0) return { removed: [], extra: 0, ok: false };
  const extra = Math.max(0, history.length - 1 - idx);
  const removed = [];
  while (history.length > idx) removed.push(history.pop());
  return { removed, extra, ok: true };
}

/**
 * 回退「当前这一对」。它不在栈顶时，**必须把后面的组一起回退** ——
 * 否则会出现「零件被恢复、后面组的销钉还在」的幽灵状态（v2.4 修过一次）。
 * @returns {{found: boolean, idx: number, removed: object[], extra: number}}
 */
export function rollbackPair(history, a, b) {
  const idx = findPairIndex(history, a, b);
  if (idx < 0) return { found: false, idx: -1, removed: [], extra: 0 };
  const r = rollbackTo(history, idx);
  return { found: true, idx, removed: r.removed, extra: r.extra };
}

/**
 * 哪些组的记录「碰过这个零件」—— 下标按从栈顶往下排列，调用方照这个顺序 splice。
 *
 * 为什么要连 extras 一起算：把「一起让位」的那件拿去切割时，如果不清理这些记录，
 * 记录里的 oldGeo 就再也没人认领，而 `changedParts()` 还会把它当成「改过的零件」
 * 带进导出 —— 结果是导出一个已经被切成两半的旧件，和两个新件一起塞进切片软件。
 * @returns {number[]}
 */
export function recordsTouching(history, mesh) {
  const out = [];
  if (!history || !mesh) return out;
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (h.a === mesh || h.b === mesh) { out.push(i); continue; }
    if ((h.extras || []).some(e => e && e.part === mesh)) out.push(i);
  }
  return out;
}

/* ---------------------------------------------------------------- 撤销决策 */

/**
 * 这一组撤销时，几何该怎么还。
 *
 * **这是整个模块唯一有风险的地方**：`dispose` 里多列一份，用户就少一个零件。
 * 四条身份守卫（C4）不是防御性编程，是四次真实事故换来的：
 *   - 同一对反复生成时，A 的当前几何可能已经是上一次的结果（要释放），
 *     也可能是原始几何本身（`curA === h.oldA`，那就绝对不能再放）
 *   - A 和 B 有可能别名同一个几何（比如沿同一条缝切出来的两半被当成一件），只许释放一次
 *   - extras 的旧几何可能就是 A 的旧几何（多件一起让位时传进来的引用），同样只许一次
 *
 * @returns {{
 *   dispose: {geo: object, why: string}[],
 *   assign: [object, object][],
 *   dowels: object[]
 * }} assign 里是 [零件, 该换回的几何] 成对，顺序为 A → B → extras
 */
export function planRestore(h) {
  const dispose = [];
  const assign = [];
  if (!h) return { dispose, assign, dowels: [] };

  const curA = h.a ? h.a.geometry : null;
  const curB = h.b ? h.b.geometry : null;

  if (curA && curA !== h.oldA && curA !== curB) {
    dispose.push({ geo: curA, why: 'A 的当前几何已经不是撤销前的原始几何' });
  }
  if (curB && curB !== h.oldB && curB !== curA) {
    dispose.push({ geo: curB, why: 'B 的当前几何已经不是撤销前的原始几何' });
  }
  if (h.a) assign.push([h.a, h.oldA]);
  if (h.b) assign.push([h.b, h.oldB]);

  for (const e of (h.extras || [])) {
    if (!e || !e.part) continue;
    const cur = e.part.geometry;
    if (cur && cur !== e.oldGeo && cur !== h.oldA && cur !== h.oldB) {
      dispose.push({ geo: cur, why: `${e.part.name || '让位件'} 的当前几何已经不是撤销前的原始几何` });
    }
    assign.push([e.part, e.oldGeo]);
  }

  /* 兜底去重：真出现「两个零件共用一份几何」时，宁可少放一次，也不能放两次
     （three.js 的 dispose 是幂等的，但二次释放会让 WebGL 缓冲计数走偏，排查起来极难）。 */
  const seen = new Set();
  const unique = [];
  for (const s of dispose) {
    if (seen.has(s.geo)) continue;
    seen.add(s.geo);
    unique.push(s);
  }
  return { dispose: unique, assign, dowels: (h.dowels || []).slice() };
}

/**
 * 换模型时要释放的全部快照几何（去重后）。
 *
 * 之前 `clearModel` 只放了 `oldA` / `oldB`，**漏了 `extras[].oldGeo`** ——
 * 每做一次「多件一起让位」就漏一份零件几何在显存里，换模型也不回收。
 * @returns {object[]}
 */
export function snapshotGeometries(history) {
  const seen = new Set();
  const out = [];
  const add = (g) => { if (g && !seen.has(g)) { seen.add(g); out.push(g); } };
  for (const h of (history || [])) {
    if (!h) continue;
    add(h.oldA);
    add(h.oldB);
    for (const e of (h.extras || [])) if (e) add(e.oldGeo);
  }
  return out;
}

/* ---------------------------------------------------------------- 汇总与导出范围 */

/** 所有被改过的零件（A / B / 让位件），去重。导出选「仅修改的零件」时用它。 */
export function changedParts(history) {
  const set = new Set();
  for (const h of (history || [])) {
    if (h.a) set.add(h.a);
    if (h.b) set.add(h.b);
    for (const e of (h.extras || [])) if (e && e.part) set.add(e.part);
  }
  return [...set];
}

/**
 * 按导出范围挑销钉。
 * 全量导出走快速通道（不比 pair），子集导出只带「这一对整对都在范围里」的销钉 ——
 * 只导出一半零件却带上那根销钉，用户会拿到一根两头都没孔的钉子。
 */
export function dowelsFor(dowels, exportParts, allParts) {
  const list = dowels || [];
  if (!exportParts || exportParts === allParts) return list.slice();
  const set = new Set(exportParts);
  return list.filter((d) => {
    const pair = d && d.userData && d.userData.pair;
    return !!(pair && pair.length && pair.every(p => set.has(p)));
  });
}

/* ---------------------------------------------------------------- 历史面板的模板串 */

/**
 * 历史列表的 HTML。转义函数由调用方注入（模块不碰 DOM，也不重复实现 esc）。
 * @param {object[]} history
 * @param {(s:any)=>string} esc
 */
export function historyRowsHTML(history, esc) {
  const e = esc || ((s) => String(s == null ? '' : s));
  return (history || []).map((h, i) => {
    const an = h.a && h.a.name, bn = h.b && h.b.name;
    const n = (h.positions ? h.positions.length : 0);
    const ex = extraCount(h);
    return `<div class="history-row"><span>${i + 1}. ${e(an)} ↔ ${e(bn)}` +
      `${ex ? `<em class="h-sub">＋${ex} 件让位</em>` : ''}</span>` +
      `<b>${n} 根</b></div>`;
  }).join('');
}
