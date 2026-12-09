/* 项目会话：把「关节 + 参数」存下来，下次重新导入同一个模型能接着做（v2.26 阶段 6 第三刀）
 *
 * 为什么**不存几何**：一个 15 件的模型几百万面，几何序列化进 localStorage 随随便便几十 MB，
 * 浏览器配额一般只有 5 MB；存进去要么失败，要么把用户别的站点数据挤掉。
 * 更关键的是：几何是「导入的文件 + 一串可重放的参数」算出来的，
 * 只要文件和参数在，重算一遍就能得到一模一样的结果 —— 存参数比存结果便宜三个数量级。
 *
 * 所以本模块只存：文件名、每组的 A/B 件名、参数、销钉数、状态、位置。
 * 恢复时一律标成 `stale`（待重算），**绝不假装已经算过**。
 *
 * 纯函数：不 import three、不碰 DOM、不读写 localStorage（读写由 main.js 做，方便测）。
 */

export const SESSION_VERSION = 1;
export const SESSION_KEY = 'dowel.session.v1';
export const MAX_JOINTS = 40;
export const MAX_CHARS = 512 * 1024;   // 约 512 KB：远低于配额，也不至于卡住主线程

const isVec = (v) => Array.isArray(v) && v.length === 3 && v.every(n => Number.isFinite(n));

/** 一条关节 → 会话里的一条（只留能重放的东西）。 */
export function jointEntryOf(h, id) {
  const params = h && h.params ? h.params : null;
  let plain = null;
  if (params) {
    plain = {};
    for (const k of Object.keys(params)) {
      const v = params[k];
      if (v && typeof v === 'object' && typeof v.x === 'number') plain[k] = [v.x, v.y, v.z];
      else if (Array.isArray(v)) {
        if (v.every(q => q && typeof q === 'object' && typeof q.x === 'number')) plain[k] = v.map(q => [q.x, q.y, q.z]);
        else if (v.every(q => typeof q === 'number' || typeof q === 'string' || typeof q === 'boolean')) plain[k] = v.slice();
      } else if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' || v == null) plain[k] = v;
    }
  }
  return {
    id: (h && h.id) || id || 'J?',
    aName: (h && h.a && h.a.name) || (h && h.aName) || '?',
    bName: (h && h.b && h.b.name) || (h && h.bName) || '?',
    pegs: (h && h.positions ? h.positions.length : (h && h.pegs) || 0),
    status: (h && h.status) || 'warn',
    issues: (h && Array.isArray(h.issues)) ? h.issues.slice(0, 4) : [],
    params: plain,
    positions: ((h && h.positions) || []).map(p => (p && typeof p.x === 'number' ? [p.x, p.y, p.z] : p)).filter(isVec),
    placeMode: (h && h.placeMode) || 'auto',
    createdAt: (h && h.createdAt) || 0,
    disabled: !!(h && h.disabled),
  };
}

/** 整个会话快照。 */
export function snapshotSession({ srcName, joints, savedAt = 0 } = {}) {
  return {
    version: SESSION_VERSION,
    savedAt,
    srcName: srcName || '',
    joints: (joints || []).slice(0, MAX_JOINTS).map((h, i) => jointEntryOf(h, 'J' + (i + 1))),
  };
}

/** 校验一份会话，坏数据一律抛错（带人话原因），绝不半信半疑地用。 */
export function validateSession(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('会话内容不是对象');
  if (obj.version !== SESSION_VERSION) {
    throw new Error(`会话版本是 ${obj.version}，这个版本只认 ${SESSION_VERSION}（可能是新版存的，先升级）`);
  }
  if (!Array.isArray(obj.joints)) throw new Error('会话里没有关节列表');
  if (obj.joints.length > MAX_JOINTS) throw new Error(`关节太多（${obj.joints.length} > ${MAX_JOINTS}），不像是本工具存的`);
  obj.joints.forEach((j, i) => {
    const at = `第 ${i + 1} 条`;
    if (!j || typeof j !== 'object') throw new Error(`${at}不是对象`);
    if (typeof j.aName !== 'string' || !j.aName) throw new Error(`${at}缺 A 件名`);
    if (typeof j.bName !== 'string' || !j.bName) throw new Error(`${at}缺 B 件名`);
    if (!Number.isInteger(j.pegs) || j.pegs < 0 || j.pegs > 400) throw new Error(`${at}销钉数不合理：${j.pegs}`);
    if (j.params != null && typeof j.params !== 'object') throw new Error(`${at}参数不是对象`);
    if (j.positions != null && (!Array.isArray(j.positions) || !j.positions.every(isVec))) {
      throw new Error(`${at}位置格式坏了（要是 [x,y,z] 数组）`);
    }
  });
  return obj;
}

/** 文本 → 会话（解析 + 校验一起做；UI 只接一个 try/catch）。 */
export function parseSession(text) {
  let obj;
  try { obj = JSON.parse(text); } catch (e) { throw new Error('会话文件不是合法 JSON'); }
  return validateSession(obj);
}

/** 大小上限：中文按字符算，跟 localStorage 的 5 MB 配额留足余量。 */
export function sessionFits(text) {
  return typeof text === 'string' && text.length > 0 && text.length <= MAX_CHARS;
}

/**
 * 恢复：按零件名核对，能对上的标成待重算。
 * @param {object} session 已校验的会话
 * @param {string[]} partNames 当前模型的件名
 * @returns {{joints:object[], missing:string[], srcMatches:boolean}}
 */
export function restoreJoints(session, partNames) {
  const have = new Set((partNames || []).map(s => String(s)));
  const joints = [], missing = new Set();
  for (const j of (session.joints || [])) {
    const aOk = have.has(j.aName), bOk = have.has(j.bName);
    if (!aOk) missing.add(j.aName);
    if (!bOk) missing.add(j.bName);
    joints.push({
      id: j.id || 'J?',
      aName: j.aName,
      bName: j.bName,
      pegs: j.pegs,
      /* 几何没跑过 —— 哪怕会话里写着「就绪」，恢复出来也只能是待重算 */
      status: 'stale',
      issues: ['从会话恢复：参数在，几何还没跑过，点「重算」'],
      params: j.params || null,
      positions: j.positions || [],
      placeMode: j.placeMode || 'auto',
      createdAt: j.createdAt || 0,
      disabled: !!j.disabled,
      missing: !(aOk && bOk),
    });
  }
  return { joints, missing: [...missing] };
}
