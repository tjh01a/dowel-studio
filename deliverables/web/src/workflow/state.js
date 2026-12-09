/* 主状态契约（v2.15 阶段 4 第二刀）
 *
 * 为什么要有这个文件：`state` 原来是 main.js 里一个 66 行的对象字面量，
 * 但**有 6 个字段根本不在字面量里**（autoPegs / hoverPlan / hoverReason / lastRes /
 * overlap / perfSkipped）——它们是在某处赋值时「顺手创建」的。这种字段永远不知道
 * 初始值是什么、谁负责清空，换模型时漏清就会把上一个模型的数字显示到新模型上。
 *
 * 现在：所有字段在这里一次声明清楚，谁创建、谁清空、归哪一层，都写在下面。
 *
 * 分层约定：
 *   - 模型级（换模型就该清）：parts / dowels / a / b / info / overlap / history / ...
 *   - 会话级（换模型也保留）：xrayPref / carveMode / wallDepth / placeMode / palette
 *   - 瞬时级（每次预览/悬停重算）：hoverPlan / hoverReason / lastPegs / *_Token
 *   - 互斥锁：busy —— 只由 loadFiles / doGenerate 的 finally 复位，本模块不动它
 */
import * as THREE from 'three';

export function createState() {
  return {
    /* ---------- 模型级 ---------- */
    parts: [],            // THREE.Mesh[]，当前模型的所有零件
    srcName: '',          // 导入的文件名（导出拼「原名+销钉版」）
    dowels: [],           // 生成的销钉网格
    a: null,              // 挖孔件（红）
    b: null,              // 配合件（蓝）
    info: null,           // 接口信息：count / rms / area / center / normal / u / v
    overlap: null,        // 当前 A/B 互嵌体积（mm³，负值表示反向），null = 没算
    history: [],          // 已完成的关节（含 oldA/oldB 快照，撤销用）
    staleJoints: [],      // v2.26 会话恢复出来的关节（只有参数、没有几何，点「重算」才变成 history）
    splitHistory: [],     // 切割撤销栈（含被替换零件的几何，换模型时必须 dispose）
    lastPegs: [],         // 最近一次布点结果（预览/复算用）
    lastRes: null,        // 最近一次 generate() 的完整返回，结果卡与 __dowel 读它
    assemble: null,       // 最近一次可装性检查（三态）
    palette: [],          // 3MF 调色板（彩色件导出用）

    /* ---------- 选择与让位 ---------- */
    multiFit: new Set(),  // 一起让位的额外零件（除 A、B 外）
    placeMode: 'auto',    // 'auto' | 'manual'
    manual: [],           // 手动布点：Vector3[]
    autoPlan: null,       // 自动布点的中间结果
    autoPegs: [],         // 自动布点的销钉预览数据
    /* v2.27.1：默认改成「按需打通」。贴形只削在位重叠，倒扣（球窝 / 箍 / 唇边）
       削完照样装不进；按需打通在贴形之后多查一次直线能不能扣进去，只有真挡才拉直，
       本来就是直筒的接口仍停在贴形这一步，不会多削。宁可默认多算一次，不让用户
       自己发现「削完了还是装不上」。 */
    carveMode: 'wall',    // 'shape' 贴形让位 | 'wall' 按需打通（默认）
    wallDepth: 0,         // 0 = 自动
    wallFlip: false,      // 插入方向翻转 180°

    /* ---------- 视图开关 ---------- */
    exploded: false,
    explodedObj: null,
    xray: false,
    xrayParts: [],
    isolate: false,
    section: false,
    xrayPref: true,       // 用户偏好：换模型也保留
    panelCollapsed: false,// v2.20 侧栏收起（会话级偏好，换模型也保留；真相在 prefs 里）
    sceneRadius: 30,      // 相机基线，frameModel() 里更新

    /* ---------- 步骤与模式 ---------- */
    step: 1,
    maxStep: 1,
    cutMode: 'none',      // 'none' | 'plane' | 'whole' | ...
    splitViewAdjusted: false,

    /* ---------- 悬停（瞬时） ---------- */
    hoverPoint: null,
    hoverPlan: null,
    hoverReason: '',

    /* ---------- 标记与圈线 ---------- */
    markers: [],
    rings: [],
    genRings: [],
    autoRings: [],
    autoMeshes: [],      // v2.25 多位置自动布点的幽灵销钉（每根一个，clearAutoPreview 统一释放）
    autoPlans: [],       // v2.25 多位置方案（锚点 + 轴向），生成时照它来
    plans: [],
    lassoNote: null,

    /* ---------- 切割（局部/整件共用） ---------- */
    split: {
      mesh: null,
      normal: new THREE.Vector3(1, 0, 0),
      point: new THREE.Vector3(),
      size: 20,            // 直径（兼容旧字段，= radius * 2）
      radius: 10,          // 作用半径
      kerf: 0.2,           // 锯缝
      shape: 'disc',       // 'disc' | 'square' | 'hex'
      flow: null,          // null 未选 | 'custom' | 'ring'
      mode: 'local',       // 'local' | 'whole'
      cutterShown: false,
      orient: 'auto',
      basePos: new THREE.Vector3(),
      baseNormal: new THREE.Vector3(1, 0, 0),
      baseQuat: new THREE.Quaternion(),
      diag: 100,
    },

    /* ---------- 异步令牌与预览缓存（瞬时） ---------- */
    splitPreviewTimer: null,
    splitPreviewToken: 0,
    splitPreview: null,
    splitPreviewMeshes: [],
    autoPreviewTimer: null,
    autoPreviewToken: 0,
    cutPreviewMeshes: [],
    cutPreviewTimer: null,
    cutPreviewToken: 0,
    analyzeToken: 0,
    perfSkipped: false,   // 面数过多时预览降级过

    /* ---------- 锁 ---------- */
    busy: false,
  };
}

/* 模块级快照：给契约测试与「这个字段是谁的」查询用 */
export const STATE_KEYS = Object.freeze(Object.keys(createState()));

/* 换模型时要清空的字段（只改数据，不碰场景对象、不 dispose、不碰 DOM）。
 *
 * 调用约定：**先把旧对象从场景移除并 dispose，再调这个函数**——
 * 因为 dispose 需要遍历 parts / dowels / history / splitHistory，
 * 这里一旦清空数组，外面就再也拿不到那些几何了。
 * busy 不在这里复位：它是 loadFiles 的 finally 管的。
 */
export function resetModelFields(state) {
  state.parts = [];
  state.dowels = [];
  state.a = null;
  state.b = null;
  state.info = null;
  state.overlap = null;
  state.history = [];
  state.staleJoints = [];
  state.splitHistory = [];
  state.lastPegs = [];
  state.lastRes = null;
  state.assemble = null;
  state.palette = [];
  state.multiFit = new Set();
  state.manual = [];
  state.autoPlan = null;
  state.autoPegs = [];
  state.markers = [];
  state.rings = [];
  state.genRings = [];
  state.autoRings = [];
  state.autoMeshes = [];
  state.autoPlans = [];
  state.plans = [];
  state.lassoNote = null;
  state.hoverPoint = null;
  state.hoverPlan = null;
  state.hoverReason = '';
  state.exploded = false;
  state.explodedObj = null;
  state.xray = false;
  state.xrayParts = [];
  state.isolate = false;
  state.section = false;
  state.step = 1;
  state.maxStep = 1;
  state.cutMode = 'none';
  state.splitViewAdjusted = false;
  state.splitPreview = null;
  state.splitPreviewMeshes = [];
  state.cutPreviewMeshes = [];
  state.perfSkipped = false;
  return state;
}

export default { createState, resetModelFields, STATE_KEYS };
