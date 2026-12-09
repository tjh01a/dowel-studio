/* 关节清单（v2.24 阶段 6 第一刀）
 *
 * 为什么单独一个模块：`history` 里的记录一直是「撤销用的几何快照 + 几个数字」，
 * 它从来没回答过用户真正关心的三个问题 ——
 *   这把关节做完了没有？  装得进去吗？  现在导出会带上谁？
 *
 * 而这三个答案一旦写进 `main.js` 的判断里，就会散在导出、结果卡、撤销、
 * 会话保存四处，各算一遍、各说一套。所以这里只做一件事：
 * **把 history 翻译成一张给人看的表**（行 + 汇总），谁要显示谁拿去用。
 *
 * 本文件不 import three、不碰 DOM、不读 state —— 全部可跑纯逻辑测试。
 *
 * 状态口径（冻结，改动先读）：
 *   ok      就绪    生成成功；复核里装配通过，且削完不再互插
 *   warn    待校验  生成成功但没做装配检查 / 削完还剩一点互插 / 复核没算成
 *   blocked 装不进  直线装配检查明确被挡（plan 给的原因会一起带出来）
 *   stale   待重算  从会话里恢复出来的关节：参数在、几何还没跑
 */

export const JOINT_STATUS_TEXT = {
  ok: '就绪',
  warn: '待校验',
  blocked: '装不进',
  stale: '待重算',
};

export const OVERLAP_TOL = 0.5;   // mm³，和 geom.js 复核里的 0.5 同一个口径

/** 稳定 ID：J1、J2……跳着删过也不复用（取当前最大值 +1）。 */
export function nextJointId(history) {
  let max = 0;
  for (const h of (history || [])) {
    const m = /^J(\d+)$/.exec(h && h.id ? h.id : '');
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return 'J' + (max + 1);
}

/**
 * 生成结果 → 关节状态。只读 `verify`（几何层已经算好的复核），不再重算任何东西。
 * @param {{verify?:object, assemble?:object, count?:number}} res
 * @returns {{status:'ok'|'warn'|'blocked', issues:string[]}}
 */
export function statusFromResult(res) {
  const issues = [];
  if (!res) return { status: 'warn', issues: ['没有生成结果'] };
  const v = res.verify || {};
  const asm = res.assemble || {};
  const asmStatus = v.assemble || asm.status || null;
  const ov = typeof v.overlapAfter === 'number' ? v.overlapAfter : null;

  if (asmStatus === 'blocked') {
    issues.push(asm.reason || '直线装配检查没通过（里面大、口子小）');
    if (ov != null && ov > OVERLAP_TOL) issues.push(`削完还互插 ${ov.toFixed(1)} mm³`);
    return { status: 'blocked', issues };
  }
  if (ov != null && ov > OVERLAP_TOL) {
    issues.push(`削完还互插 ${ov.toFixed(1)} mm³，可能装不到底`);
    return { status: 'warn', issues };
  }
  if (ov == null) issues.push('成品互嵌尚未核实');
  if (res.rejected?.length) issues.push(`跳过 ${res.rejected.length} 个销位`);
  for (const extra of res.extraResults || []) if (extra.error) issues.push(extra.error);
  if (asmStatus === 'pass') return { status: issues.length ? 'warn' : 'ok', issues };
  /* 没有装配结论：不能让「没验」看起来像「验过了」 */
  issues.unshift(asmStatus === 'unknown'
    ? ('装配检查没算成：' + (asm.reason || '原因不明'))
    : '只消除了互嵌，没做直线装配检查');
  return { status: 'warn', issues };
}

/** 给一条记录补上阶段 6 的元数据（幂等：已经有的不覆盖）。 */
export function stampJoint(h, { id, status, issues, createdAt, disabled } = {}) {
  if (!h) return h;
  if (!h.id) h.id = id || 'J?';
  if (!h.status) h.status = status || 'warn';
  if (!Array.isArray(h.issues)) h.issues = issues ? issues.slice() : [];
  if (!h.createdAt) h.createdAt = createdAt || 0;
  if (typeof h.disabled !== 'boolean') h.disabled = !!disabled;
  return h;
}

/** 一条记录 → 一行清单数据。几何对象只取名字，行里不留引用（免得表格把人钉在显存里）。 */
export function jointRow(h, idx) {
  const pegs = h && h.positions ? h.positions.length : ((h && h.pegs) || 0);
  const status = (h && h.status) || 'warn';
  const aName = (h && h.a && h.a.name) || (h && h.aName) || '?';
  const bName = (h && h.b && h.b.name) || (h && h.bName) || '?';
  return {
    idx,
    id: (h && h.id) || ('J' + (idx + 1)),
    aName,
    bName,
    pegs,
    extras: h && h.extras ? h.extras.length : 0,
    status: JOINT_STATUS_TEXT[status] ? status : 'warn',
    statusText: JOINT_STATUS_TEXT[status] || '待校验',
    issues: (h && Array.isArray(h.issues)) ? h.issues.slice() : [],
    disabled: !!(h && h.disabled),
    createdAt: (h && h.createdAt) || 0,
    /* 会话恢复出来的条目没有几何对象（a 是网格），据此区分「还没算」和「算过」 */
    stale: status === 'stale' && !(h && h.a),
  };
}

export function jointRows(history) {
  return (history || []).map((h, i) => jointRow(h, i));
}

/** 清单排序：只影响显示顺序，**不动 history 栈**（撤销必须从栈顶往下，C2）。 */
export function sortRows(rows, mode = 'id') {
  const out = rows.slice();
  if (mode === 'name') {
    out.sort((x, y) => (x.aName + x.bName).localeCompare(y.aName + y.bName) || x.idx - y.idx);
  } else if (mode === 'pegs') {
    out.sort((x, y) => y.pegs - x.pegs || x.idx - y.idx);
  } else {
    out.sort((x, y) => x.idx - y.idx);
  }
  return out;
}

/**
 * 汇总：导出前要说清楚「这包里到底有几个关节、几个没验过、几个还互嵌」。
 * 只统计**未禁用**的关节 —— 禁用的不该出现在导出警告里，也不该算进销钉数。
 * @returns {{total:number,active:number,disabled:number,pegs:number,
 *            ok:number,warn:number,blocked:number,stale:number,
 *            issues:{id:string,status:string,text:string}[]}}
 */
export function jointSummary(history) {
  const s = { total: 0, active: 0, disabled: 0, pegs: 0, ok: 0, warn: 0, blocked: 0, stale: 0, issues: [] };
  for (const h of (history || [])) {
    s.total++;
    if (h && h.disabled) { s.disabled++; continue; }
    s.active++;
    const row = jointRow(h, s.total - 1);
    s.pegs += row.pegs;
    s[row.status] = (s[row.status] || 0) + 1;
    for (const t of row.issues) s.issues.push({ id: row.id, status: row.status, text: t });
    if (!row.issues.length && row.status !== 'ok') {
      s.issues.push({ id: row.id, status: row.status, text: '没有装配结论，导出后请先试装一对' });
    }
  }
  return s;
}

/** 一句话说清汇总（抽屉、清单卡头都用这一句，避免两处口径不一致）。 */
export function summaryLine(s) {
  if (!s || !s.total) return '还没有关节';
  const bits = [];
  if (s.ok) bits.push(`${s.ok} 就绪`);
  if (s.warn) bits.push(`${s.warn} 待校验`);
  if (s.blocked) bits.push(`${s.blocked} 装不进`);
  if (s.stale) bits.push(`${s.stale} 待重算`);
  const dis = s.disabled ? ` · 已禁用 ${s.disabled} 个` : '';
  return `${s.active} 个关节（${bits.join(' / ') || '无状态'}）· ${s.pegs} 根销钉${dis}`;
}

export function toggleDisabled(h) {
  if (!h) return false;
  h.disabled = !h.disabled;
  return h.disabled;
}

/** 参数 → 纯数据（复制设置 / 会话保存都要这一份；Vector3 一律转数组）。 */
export function plainParams(params) {
  if (!params) return null;
  const out = {};
  for (const k of Object.keys(params)) {
    const v = params[k];
    if (v && typeof v === 'object' && typeof v.x === 'number' && typeof v.y === 'number') {
      out[k] = [v.x, v.y, v.z];
    } else if (Array.isArray(v)) {
      /* 只留「纯值数组」：数字/字符串/布尔/向量。混了网格、函数、对象的数组整条丢掉 ——
         存进去也还原不了，还会把会话撑到几百 KB。 */
      const plain = v.filter(x => typeof x === 'number' || typeof x === 'string' || typeof x === 'boolean');
      const vecs = v.every(x => x && typeof x === 'object' && typeof x.x === 'number' &&
        typeof x.y === 'number' && typeof x.z === 'number');
      if (vecs) out[k] = v.map(x => [x.x, x.y, x.z]);
      else if (plain.length === v.length) out[k] = plain.slice();
    } else if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' || v == null) {
      out[k] = v;
    }
    /* 别的类型（网格、回调）直接丢掉：它们进了会话也还原不了 */
  }
  return out;
}
