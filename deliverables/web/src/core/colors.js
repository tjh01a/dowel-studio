/* 颜色语义（v2.14 从 main.js 抽出的单一真源）
 *
 * 冻结项，不要改：
 *   A 件 = 红，B 件 = 蓝，切割 / 锯缝 = 琥珀。
 * 界面上「蓝色减去红色」这句话就是靠这三组颜色让人看懂的，
 * 改数值等于把说明书和实物对错位。
 */
export const COL_A = 0xE5484D;      // A 件：红
export const COL_A_EM = 0x3A0A0C;   // A 件自发光（选中态）
export const COL_B = 0x3B82F6;      // B 件：蓝
export const COL_B_EM = 0x0A1F3A;   // B 件自发光（选中态）
export const COL_CUT = 0xF5A623;    // 切割 / 锯缝：琥珀，避免与 A 红撞色

/* CSS 里对应的变量（style.css / index.html 的 --sem-a / --sem-b），
   改动颜色时两边一起改；本轮只登记，不动样式。 */
export const CSS_SEM = { a: '#e5484d', b: '#3b82f6' };

export default { COL_A, COL_A_EM, COL_B, COL_B_EM, COL_CUT, CSS_SEM };
