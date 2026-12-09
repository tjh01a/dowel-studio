/* 纯字符串工具（v2.14 从 main.js 抽出）
 *
 * 契约：全部是纯函数——不读全局 state、不碰 DOM、不依赖 three。
 * 这样才可以在 Node 里直接单测（test_core_units.mjs）。
 */

/* 文件名安全化：路径分隔符、Windows 非法字符、空白统一换下划线，截 60 字 */
export function safeName(s) {
  return String(s == null ? '' : s).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);
}

/* 导出文件名 = 导入的文件原名 + 「+销钉版」，例如 吸血魔兽.fbx → 吸血魔兽+销钉版
 * 注意：这里只接收显式名称。要不要回落到「当前导入的文件名」由调用方决定（main.js 的包装负责），
 * 避免本模块反向依赖 UI 状态。 */
export function exportStem(name) {
  let n = String(name == null ? 'model' : name).replace(/^.*[\\/]/, '');
  n = n.replace(/\.[^.]+$/, '').trim();          // 去掉 .fbx / .stl / .3mf 之类
  n = n.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80);
  if (!n) n = 'model';
  return `${n}+销钉版`;
}

/* 面数显示：一万以上按「万」，否则千分位 */
export function fmtTris(n) {
  const v = Number(n) || 0;
  return v >= 10000 ? (v / 10000).toFixed(1) + ' 万' : v.toLocaleString('en-US');
}
