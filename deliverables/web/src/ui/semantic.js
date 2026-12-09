/* v2.23 语义编码：A / B / 切削 用「颜色 + 字母 + 形状」三重表达。
 *
 * 为什么单独一个模块：这三个角色的文案以前散在切削图例、布点图例、状态条里各写一份
 * （红色件 / 蓝色件 / A 侧 / B 侧），改一处忘一处；而且都只有一个小色点 ——
 * 对色弱用户等于没有信息。集中到这里之后：字母和形状一处定义，还能在 Node 里单测。
 *
 * 形状约定（冻结）：
 *   a   → 圆形   （字母 A）
 *   b   → 圆角方 （字母 B）
 *   cut → 扁条   （剪刀符号）
 * 颜色仍由 CSS 的 --sem-a / --sem-b / --sem-cut 提供，本模块不碰颜色值。
 */

export const ROLES = Object.freeze({
  a: Object.freeze({ letter: 'A', shape: 'circle', name: 'A 件', colorName: '红', cls: 'a' }),
  b: Object.freeze({ letter: 'B', shape: 'square', name: 'B 件', colorName: '蓝', cls: 'b' }),
  cut: Object.freeze({ letter: '✂', shape: 'bar', name: '切削', colorName: '琥珀', cls: 'cut' }),
});

/* 状态图标：文字已经在，图标是给「扫一眼」和「读屏不念符号」用的第二重线索 */
export const STATUS_ICONS = Object.freeze({
  ok: '✔', warn: '⚠', bad: '✕', unknown: '?',
});

export function roleOf(key) {
  const r = ROLES[key];
  if (!r) throw new Error(`未知角色：${key}（只认 a / b / cut）`);
  return r;
}

/** 带字母的徽章元素（i 标签 + aria-hidden：字母是视觉冗余，读屏听文字即可） */
export function badgeHtml(key) {
  const r = roleOf(key);
  return `<i class="cdot ${r.cls}" aria-hidden="true">${r.letter}</i>`;
}

/** 「A 件（红）」—— 字母 + 颜色名，两个通道都说一遍 */
export function roleLabel(key) {
  const r = roleOf(key);
  return `${r.name}（${r.colorName}）`;
}

/** 只取件名：「A 件」 */
export function roleName(key) {
  return roleOf(key).name;
}

export function statusIcon(kind) {
  const ic = STATUS_ICONS[kind];
  if (!ic) throw new Error(`未知状态：${kind}（只认 ok / warn / bad / unknown）`);
  return ic;
}

/** 图标 + 文字，图标 aria-hidden */
export function statusHtml(kind, text) {
  return `<i class="st ${kind}" aria-hidden="true">${statusIcon(kind)}</i>${text}`;
}
