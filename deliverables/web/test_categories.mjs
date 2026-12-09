/* 测试分类表（v2.27 阶段 7 第一刀）
 *
 * 为什么单独一个文件：分类被 runner、preflight、文档三处共用，
 * 写在 runner 里就会出现「文档说 8 个几何测试、runner 跑 9 个」这种对不上的事。
 *
 * 分类口径（冻结）：
 *   unit-geom    纯几何/内核，不碰 DOM、不开浏览器
 *   unit-format  纯格式/纯函数（导入导出命名、颜色、3MF 解析、状态契约等）
 *   ui           界面契约（动效、焦点、播报、语义、窄屏抽屉），要浏览器
 *   flow         真实任务路径（导入→选件→切割/布点→生成→撤销→导出）
 *   large        大模型 / 性能 / 需要外部调试端口，默认不跑，单独触发
 *   visual       基准截图比对（visual_check.mjs，不算 test_*.mjs）
 */

export const CATEGORIES = ['unit-geom', 'unit-format', 'ui', 'flow', 'large', 'visual'];

export const CATEGORY_TEXT = {
  'unit-geom': '几何单测',
  'unit-format': '格式/纯函数单测',
  ui: '界面契约（浏览器）',
  flow: '用户路径 E2E（浏览器）',
  large: '大模型/性能（默认不跑）',
  visual: '基准截图比对',
};

/* 显式名单。没列到的 test_*.mjs 落到 unit-geom，并在 runner 里打一行 ⚠ 提示补分类。 */
const EXPLICIT = {
  /* 几何内核 */
  'unit-geom': [
    'test_audit_geom', 'test_joint_machining', 'test_contact_scale', 'test_cutplane_peg', 'test_geom_trust',
    'test_ring_fit', 'test_section_refine', 'test_shape_cut', 'test_solid_repair',
    'test_split_local', 'test_surface_peg', 'test_wall_carve',
  ],
  /* 格式与纯函数 */
  'unit-format': [
    'test_core_units', 'test_format_roundtrip', 'test_state_contract', 'test_refresh_contract',
    'test_geometry_ownership', 'test_joints', 'test_joint_list', 'test_session', 'test_spread',
    'test_pins_propose', 'test_cut_gesture', 'test_multi_fit', 'test_default_clearance',
  ],
  /* 界面契约 */
  ui: [
    'test_motion', 'test_drawer', 'test_a11y', 'test_semantic',
  ],
  /* 真实路径 */
  flow: [
    'test_ui_v2', 'test_v22', 'test_import_txn', 'test_ab_colors', 'test_lasso',
    'test_export_name', 'test_ring_cut', 'test_split_flow', 'test_split_local_ui',
    'test_multi_fit_ui', 'test_multi_fit_history', 'test_stage6_ui',
  ],
  /* 大模型 / 性能 / 外部端口 */
  large: [
    'test_big_perf', 'test_multi_fit_e2e', 'test_audit_e2e',
  ],
};

const FLAT = new Map();
for (const [cat, names] of Object.entries(EXPLICIT)) {
  for (const n of names) FLAT.set(n, cat);
}

/** 归到哪一类；未登记返回 unit-geom 并标记 known=false，便于 runner 提醒。 */
export function categoryOf(name) {
  const hit = FLAT.get(name);
  return { category: hit || 'unit-geom', known: !!hit };
}

/** 全部已知分类的数量（文档与 --list 用）。 */
export function countByCategory(names) {
  const out = {};
  for (const c of CATEGORIES) out[c] = 0;
  for (const n of names) {
    const { category } = categoryOf(n);
    out[category] = (out[category] || 0) + 1;
  }
  return out;
}
