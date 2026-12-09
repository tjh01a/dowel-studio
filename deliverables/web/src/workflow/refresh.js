/* 刷新契约（v2.16 阶段 4 第三刀前置）
 *
 * 为什么要有这个文件：`main.js` 里「改完 state 之后刷界面」是散着写的。
 * 同一个序列 `updateColors() → renderParts() → updateStats()` 手抄了 4 遍，
 * 每次抄的顺序还不完全一样（有的把 renderMultiFit 塞在中间）。
 * 这种写法有三个具体毛病：
 *
 *   1. 顺序靠记：谁在前谁在后没写下来，改动时只能靠印象，漏调就直接「数据变了界面没刷」。
 *   2. 重复刷：同一次操作里两次调用 updateStats()，或者一次操作里本来只想刷数字，
 *      结果零件列表也重绘了一遍（大模型上 renderParts 要重建 DOM，是实打实的卡顿）。
 *   3. 拼错静默失败：`renderPart()` 少个 s 不报错，界面永远不更新 —— 最难查的那类 bug。
 *
 * 这里把「有哪些刷新项、按什么顺序刷」写成一份契约：
 *   - `REFRESH_ORDER` 是唯一真源，顺序就是依赖顺序（先上色，再列表，最后数字与文案）。
 *   - `mark()` 只标脏，标错名字当场抛错（拼错立刻炸，不再静默）。
 *   - `flush()` 去重后按契约顺序一次刷完；刷新过程中新标脏的项留到下一轮，不递归。
 *   - 某一项抛错不影响其它项刷完，错误收集后交回调用方（界面不能因为一处报错整片不刷）。
 *
 * 本模块不读 state、不碰 DOM、不 import three —— 可以在 Node 里直接单测。
 */

/* 刷新项按依赖顺序排列：
 *   colors     上色（材质）—— 必须先于任何读材质的地方
 *   markers    3D 里的手动销钉标记
 *   parts      零件列表（renderParts 内部会顺带 renderSlots）
 *   slots      A / B 槽
 *   multiFit   多件一起让位的列表
 *   stats      顶栏数字
 *   interface  接口说明（接触点 / 平面度 / 面积）
 *   assembly   装配说明（能不能扣进去）
 *   manual     手动布点计数与按钮
 *   history    历史与撤销
 *   splitUndo  切割撤销按钮
 *   stepButtons 步骤条按钮
 *
 * 注意：这个顺序**不是任意排的**。多件列表要在 stats 之前，因为两者都读 state.multiFit，
 * 而 stats 里会显示「已选 N 件一起让位」；反过来刷会出现数字比列表旧一帧的情况。
 */
export const REFRESH_ORDER = Object.freeze([
  'colors', 'markers', 'parts', 'slots', 'multiFit',
  'stats', 'interface', 'assembly', 'manual',
  'history', 'splitUndo', 'stepButtons',
]);

const ORDER_INDEX = (() => {
  const m = new Map();
  REFRESH_ORDER.forEach((n, i) => m.set(n, i));
  return m;
})();

function assertName(name) {
  if (!ORDER_INDEX.has(name)) {
    throw new Error(`未知刷新项「${name}」—— 可用的有：${REFRESH_ORDER.join(' / ')}`);
  }
}

/**
 * 建一个刷新器。
 * @param {Record<string, Function>} handlers 刷新项 → 实际函数。
 *   键必须在 REFRESH_ORDER 里；给了契约外的键直接报错（防止改名后旧名字还在跑）。
 * @param {{ throwOnError?: boolean }} [opts]
 *   throwOnError=true 时，flush 结束把第一个错误抛出去；默认 false，只收集。
 */
export function createRefresher(handlers = {}, opts = {}) {
  for (const k of Object.keys(handlers)) assertName(k);
  const dirty = new Set();
  let flushing = false;
  const stats = { flushes: 0, runs: 0, errors: 0, skipped: 0 };

  function pending() {
    return [...dirty].sort((x, y) => ORDER_INDEX.get(x) - ORDER_INDEX.get(y));
  }

  return {
    /** 标脏。可传单个名字或名字数组；返回本次**新增**的项（已标过的不算）。 */
    mark(names) {
      const list = Array.isArray(names) ? names : [names];
      const added = [];
      for (const n of list) {
        assertName(n);
        if (!handlers[n]) throw new Error(`刷新项「${n}」没有接函数 —— 别让它标脏后什么都不做`);
        if (!dirty.has(n)) { dirty.add(n); added.push(n); }
      }
      return added;
    },

    /** 当前待刷项，已按契约顺序排好。 */
    pending,

    /** 是否还有没刷的。 */
    get dirty() { return dirty.size > 0; },

    /**
     * 按契约顺序一次刷完。
     * 返回 { ran, errors, skipped, nested }：
     *   - ran     实际跑过的项（按顺序）
     *   - errors  [{ name, error }]，默认不影响其它项
     *   - skipped 标过脏但没接函数的项（正常应为空，mark() 已经拦了）
     *   - nested  =true 表示在刷新过程中又被调用，这次直接返回，留给外层收尾
     */
    flush() {
      if (flushing) return { ran: [], errors: [], skipped: [], nested: true };
      const batch = pending();
      dirty.clear();          // 先清，这样刷新过程中新标脏的会留到下一轮
      flushing = true;
      const ran = [], errors = [], skipped = [];
      try {
        for (const name of batch) {
          const fn = handlers[name];
          if (!fn) { skipped.push(name); stats.skipped++; continue; }
          try {
            fn();
            ran.push(name);
            stats.runs++;
          } catch (error) {
            errors.push({ name, error });
            stats.errors++;
            // 打日志本身也不许把整轮刷新拖垮
            try {
              if (typeof console !== 'undefined' && console.error) console.error(`[刷新失败] ${name}`, error);
            } catch (e2) { /* 忽略 */ }
          }
        }
      } finally {
        flushing = false;
        stats.flushes++;
      }
      if (errors.length && opts.throwOnError) throw errors[0].error;
      return { ran, errors, skipped, nested: false };
    },

    /** 清空待刷队列与统计（测试用；换模型时不需要，因为界面本来就会重刷一遍）。 */
    reset() {
      dirty.clear();
      stats.flushes = 0; stats.runs = 0; stats.errors = 0; stats.skipped = 0;
    },

    /** 只读快照，给调试与测试看。 */
    get stats() { return { ...stats }; },

    /** 契约现状：哪些项接了函数、哪些还空着。 */
    describe() {
      return {
        order: [...REFRESH_ORDER],
        wired: REFRESH_ORDER.filter(n => !!handlers[n]),
        unwired: REFRESH_ORDER.filter(n => !handlers[n]),
      };
    },
  };
}
