# -*- coding: utf-8 -*-
"""生成《已拆件手办模型的「加销钉」能力 — 可行性调研与实施计划书》"""
import os
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_ALIGN_VERTICAL
from docx.enum.section import WD_SECTION
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

BASE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(BASE, "assets")

NAVY = RGBColor(0x1F, 0x3A, 0x5F)
TEAL = RGBColor(0x2F, 0x6F, 0x8F)
RED = RGBColor(0xB2, 0x3A, 0x48)
BODY = RGBColor(0x22, 0x2A, 0x33)
MUTED = RGBColor(0x6B, 0x77, 0x85)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)

NAVY_HEX = "1F3A5F"
TEAL_HEX = "2F6F8F"
RED_HEX = "B23A48"
BORDER_HEX = "D5DCE4"
ZEBRA_HEX = "F5F7FA"
CALL_FILL = "EDF4F8"
WARN_FILL = "FBF2F2"

HEAD_FONT = "微软雅黑"
BODY_FONT = "宋体"

doc = Document()

# ------------------------------------------------------------------ 页面与默认样式
sec = doc.sections[0]
sec.page_width = Cm(21.0)
sec.page_height = Cm(29.7)
sec.top_margin = Cm(2.3)
sec.bottom_margin = Cm(2.1)
sec.left_margin = Cm(2.3)
sec.right_margin = Cm(2.3)
sec.header_distance = Cm(1.2)
sec.footer_distance = Cm(1.1)
sec.different_first_page_header_footer = True

normal = doc.styles["Normal"]
normal.font.name = BODY_FONT
normal.font.size = Pt(10.5)
normal.font.color.rgb = BODY
normal._element.rPr.rFonts.set(qn("w:eastAsia"), BODY_FONT)
normal.paragraph_format.line_spacing = 1.55
normal.paragraph_format.space_after = Pt(4)

for name, size in (("Heading 1", 16), ("Heading 2", 12.5), ("Heading 3", 11)):
    st = doc.styles[name]
    st.font.name = HEAD_FONT
    st.font.size = Pt(size)
    st.font.bold = True
    st.font.color.rgb = NAVY
    st._element.rPr.rFonts.set(qn("w:eastAsia"), HEAD_FONT)


# ------------------------------------------------------------------ 工具函数
def set_run(run, size=10.5, bold=False, color=BODY, font=BODY_FONT, italic=False):
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.italic = italic
    run.font.color.rgb = color
    run.font.name = font
    run._element.get_or_add_rPr().rFonts.set(qn("w:eastAsia"), font)


def para(text="", size=10.5, bold=False, color=BODY, align=WD_ALIGN_PARAGRAPH.JUSTIFY,
         before=0, after=4, line=1.55, indent=0, font=BODY_FONT, keep=False):
    p = doc.add_paragraph()
    p.alignment = align
    pf = p.paragraph_format
    pf.space_before = Pt(before)
    pf.space_after = Pt(after)
    pf.line_spacing = line
    if indent:
        pf.first_line_indent = Cm(indent)
    if keep:
        pf.keep_with_next = True
    if text:
        set_run(p.add_run(text), size=size, bold=bold, color=color, font=font)
    return p


def rich(parts, size=10.5, align=WD_ALIGN_PARAGRAPH.JUSTIFY, before=0, after=4, line=1.55, indent=0):
    """parts: list of (text, bold, color)"""
    p = doc.add_paragraph()
    p.alignment = align
    pf = p.paragraph_format
    pf.space_before = Pt(before)
    pf.space_after = Pt(after)
    pf.line_spacing = line
    if indent:
        pf.first_line_indent = Cm(indent)
    for t, b, c in parts:
        set_run(p.add_run(t), size=size, bold=b, color=c)
    return p


def h1(num, title):
    p = doc.add_paragraph(style="Heading 1")
    pf = p.paragraph_format
    pf.space_before = Pt(20)
    pf.space_after = Pt(9)
    pf.line_spacing = 1.2
    pf.keep_with_next = True
    set_run(p.add_run(num + "  "), size=15, bold=True, color=TEAL, font=HEAD_FONT)
    set_run(p.add_run(title), size=15, bold=True, color=NAVY, font=HEAD_FONT)
    pPr = p._p.get_or_add_pPr()
    pBdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), "10")
    bottom.set(qn("w:space"), "6")
    bottom.set(qn("w:color"), NAVY_HEX)
    pBdr.append(bottom)
    pPr.append(pBdr)
    return p


def h2(num, title):
    p = doc.add_paragraph(style="Heading 2")
    pf = p.paragraph_format
    pf.space_before = Pt(13)
    pf.space_after = Pt(5)
    pf.line_spacing = 1.3
    pf.keep_with_next = True
    set_run(p.add_run(num + "  "), size=12, bold=True, color=TEAL, font=HEAD_FONT)
    set_run(p.add_run(title), size=12, bold=True, color=NAVY, font=HEAD_FONT)
    return p


def h3(title):
    p = doc.add_paragraph(style="Heading 3")
    pf = p.paragraph_format
    pf.space_before = Pt(9)
    pf.space_after = Pt(3)
    pf.line_spacing = 1.35
    pf.keep_with_next = True
    set_run(p.add_run(title), size=10.5, bold=True, color=BODY, font=HEAD_FONT)
    return p


def bullet(text, level=0, bold_prefix=None):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.left_indent = Cm(0.75 + 0.7 * level)
    pf.first_line_indent = Cm(-0.45)
    pf.space_before = Pt(0)
    pf.space_after = Pt(3)
    pf.line_spacing = 1.5
    mark = "▪ " if level == 0 else "– "
    set_run(p.add_run(mark), size=9.5, color=TEAL, bold=True)
    if bold_prefix:
        set_run(p.add_run(bold_prefix), size=10.5, bold=True, color=BODY)
    set_run(p.add_run(text), size=10.5, color=BODY)
    return p


def numbered(n, text, bold_prefix=None):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.left_indent = Cm(0.9)
    pf.first_line_indent = Cm(-0.9)
    pf.space_before = Pt(0)
    pf.space_after = Pt(4)
    pf.line_spacing = 1.5
    set_run(p.add_run(f"{n}  "), size=10.5, bold=True, color=TEAL)
    if bold_prefix:
        set_run(p.add_run(bold_prefix), size=10.5, bold=True, color=BODY)
    set_run(p.add_run(text), size=10.5, color=BODY)
    return p


def shade(cell, hex_fill):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_fill)
    tcPr.append(shd)


def cell_margins(table, top=60, bottom=60, left=100, right=100):
    tblPr = table._tbl.tblPr
    mar = OxmlElement("w:tblCellMar")
    for side, val in (("top", top), ("left", left), ("bottom", bottom), ("right", right)):
        el = OxmlElement(f"w:{side}")
        el.set(qn("w:w"), str(val))
        el.set(qn("w:type"), "dxa")
        mar.append(el)
    tblPr.append(mar)


def table_borders(table, color=BORDER_HEX, sz="4"):
    tblPr = table._tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), "single")
        el.set(qn("w:sz"), sz)
        el.set(qn("w:space"), "0")
        el.set(qn("w:color"), color)
        borders.append(el)
    tblPr.append(borders)


def make_table(headers, rows, widths, font_size=9, header_fill=NAVY_HEX, zebra=True,
               first_col_bold=False, align_center=None):
    t = doc.add_table(rows=1, cols=len(headers))
    t.alignment = 1  # center
    t.autofit = False
    table_borders(t)
    cell_margins(t)
    tblPr = t._tbl.tblPr
    tblW = OxmlElement("w:tblW")
    tblW.set(qn("w:w"), str(int(sum(widths) * 567)))
    tblW.set(qn("w:type"), "dxa")
    tblPr.append(tblW)
    layout = OxmlElement("w:tblLayout")
    layout.set(qn("w:type"), "fixed")
    tblPr.append(layout)
    hdr = t.rows[0]
    trPr = hdr._tr.get_or_add_trPr()
    trPr.append(OxmlElement("w:tblHeader"))
    trPr.append(OxmlElement("w:cantSplit"))
    for i, htext in enumerate(headers):
        c = hdr.cells[i]
        c.width = Cm(widths[i])
        c.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
        shade(c, header_fill)
        p = c.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_before = Pt(1)
        p.paragraph_format.space_after = Pt(1)
        p.paragraph_format.line_spacing = 1.25
        set_run(p.add_run(htext), size=font_size, bold=True, color=WHITE, font=HEAD_FONT)

    for r_idx, row in enumerate(rows):
        cells = t.add_row().cells
        trPr = t.rows[-1]._tr.get_or_add_trPr()
        trPr.append(OxmlElement("w:cantSplit"))
        for i, val in enumerate(row):
            c = cells[i]
            c.width = Cm(widths[i])
            c.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
            if zebra and r_idx % 2 == 1:
                shade(c, ZEBRA_HEX)
            p = c.paragraphs[0]
            p.paragraph_format.space_before = Pt(1)
            p.paragraph_format.space_after = Pt(1)
            p.paragraph_format.line_spacing = 1.3
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER if (align_center and i in align_center) else WD_ALIGN_PARAGRAPH.LEFT
            bold = first_col_bold and i == 0
            set_run(p.add_run(str(val)), size=font_size, bold=bold,
                    color=NAVY if bold else BODY)
    return t


def caption(text):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(3)
    p.paragraph_format.space_after = Pt(10)
    set_run(p.add_run(text), size=8.5, color=MUTED, font=HEAD_FONT)


def callout(title, lines, fill=CALL_FILL, bar=TEAL_HEX, title_color=TEAL):
    t = doc.add_table(rows=1, cols=1)
    t.autofit = False
    tblPr = t._tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        el = OxmlElement(f"w:{edge}")
        if edge == "left":
            el.set(qn("w:val"), "single")
            el.set(qn("w:sz"), "24")
            el.set(qn("w:color"), bar)
        else:
            el.set(qn("w:val"), "nil")
        el.set(qn("w:space"), "0")
        borders.append(el)
    tblPr.append(borders)
    tblW = OxmlElement("w:tblW")
    tblW.set(qn("w:w"), str(int(16.4 * 567)))
    tblW.set(qn("w:type"), "dxa")
    tblPr.append(tblW)
    layout = OxmlElement("w:tblLayout")
    layout.set(qn("w:type"), "fixed")
    tblPr.append(layout)
    cell_margins(t, top=110, bottom=110, left=180, right=160)
    c = t.rows[0].cells[0]
    c.width = Cm(16.4)
    shade(c, fill)
    p0 = c.paragraphs[0]
    p0.paragraph_format.space_before = Pt(0)
    p0.paragraph_format.space_after = Pt(3)
    p0.paragraph_format.line_spacing = 1.3
    set_run(p0.add_run(title), size=9.5, bold=True, color=title_color, font=HEAD_FONT)
    for line in lines:
        p = c.add_paragraph()
        p.paragraph_format.space_before = Pt(0)
        p.paragraph_format.space_after = Pt(2)
        p.paragraph_format.line_spacing = 1.45
        p.paragraph_format.left_indent = Cm(0.0)
        set_run(p.add_run(line), size=9.5, color=BODY)
    doc.add_paragraph().paragraph_format.space_after = Pt(2)
    return t


def add_page_field(paragraph, instr="PAGE"):
    run = paragraph.add_run()
    f1 = OxmlElement("w:fldChar"); f1.set(qn("w:fldCharType"), "begin")
    it = OxmlElement("w:instrText"); it.set(qn("xml:space"), "preserve"); it.text = f" {instr} "
    f2 = OxmlElement("w:fldChar"); f2.set(qn("w:fldCharType"), "separate")
    t = OxmlElement("w:t"); t.text = "1"
    f3 = OxmlElement("w:fldChar"); f3.set(qn("w:fldCharType"), "end")
    run._r.append(f1); run._r.append(it); run._r.append(f2); run._r.append(t); run._r.append(f3)
    set_run(run, size=8, color=MUTED, font=HEAD_FONT)


# ------------------------------------------------------------------ 页眉页脚
hdr = sec.header
hp = hdr.paragraphs[0]
hp.alignment = WD_ALIGN_PARAGRAPH.RIGHT
set_run(hp.add_run("已拆件手办模型的「加销钉」能力  ·  可行性调研与实施计划书"), size=8, color=MUTED, font=HEAD_FONT)
pPr = hp._p.get_or_add_pPr()
pBdr = OxmlElement("w:pBdr")
bottom = OxmlElement("w:bottom")
bottom.set(qn("w:val"), "single"); bottom.set(qn("w:sz"), "4")
bottom.set(qn("w:space"), "4"); bottom.set(qn("w:color"), BORDER_HEX)
pBdr.append(bottom); pPr.append(pBdr)

ftr = sec.footer
fp = ftr.paragraphs[0]
fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
set_run(fp.add_run("第 "), size=8, color=MUTED, font=HEAD_FONT)
add_page_field(fp, "PAGE")
set_run(fp.add_run(" 页  /  共 "), size=8, color=MUTED, font=HEAD_FONT)
add_page_field(fp, "NUMPAGES")
set_run(fp.add_run(" 页"), size=8, color=MUTED, font=HEAD_FONT)

# ================================================================== 封面
for _ in range(8):
    para("", after=0)

p = doc.add_paragraph()
p.paragraph_format.space_after = Pt(10)
set_run(p.add_run("技术可行性调研  ·  内部文档"), size=9, bold=True, color=TEAL, font=HEAD_FONT)

p = doc.add_paragraph()
p.paragraph_format.space_after = Pt(6)
p.paragraph_format.line_spacing = 1.15
set_run(p.add_run("已拆件手办模型的"), size=27, bold=True, color=NAVY, font=HEAD_FONT)

p = doc.add_paragraph()
p.paragraph_format.space_after = Pt(8)
p.paragraph_format.line_spacing = 1.15
set_run(p.add_run("「加销钉」能力"), size=27, bold=True, color=NAVY, font=HEAD_FONT)

p = doc.add_paragraph()
p.paragraph_format.space_after = Pt(16)
set_run(p.add_run("可行性调研与实施计划书"), size=15, color=TEAL, font=HEAD_FONT)

# 细线
p = doc.add_paragraph()
p.paragraph_format.space_after = Pt(22)
pPr = p._p.get_or_add_pPr()
pBdr = OxmlElement("w:pBdr")
bottom = OxmlElement("w:bottom")
bottom.set(qn("w:val"), "single"); bottom.set(qn("w:sz"), "12")
bottom.set(qn("w:space"), "1"); bottom.set(qn("w:color"), NAVY_HEX)
pBdr.append(bottom); pPr.append(pBdr)

meta = [
    ("文档版本", "v1.0（调研结论版）"),
    ("编制日期", "2026 年 12 月 2 日"),
    ("调研对象", "Orca Slicer v2.5.3 源码；Bambu Studio master 对照"),
    ("应用场景", "26 件拆分手办（约 25 万面 / 328×185×294 mm / PLA·FDM）"),
    ("核心结论", "可实现；推荐“独立几何工具 + 复用 Orca 算法思想”，不 fork 切片器"),
]
t = doc.add_table(rows=0, cols=2)
t.autofit = False
for k, v in meta:
    cells = t.add_row().cells
    cells[0].width = Cm(3.4)
    cells[1].width = Cm(12.6)
    p0 = cells[0].paragraphs[0]
    p0.paragraph_format.space_after = Pt(7)
    set_run(p0.add_run(k), size=9, color=MUTED, font=HEAD_FONT)
    p1 = cells[1].paragraphs[0]
    p1.paragraph_format.space_after = Pt(7)
    set_run(p1.add_run(v), size=9.5, color=BODY, bold=(k == "核心结论"),
            font=HEAD_FONT if k == "核心结论" else BODY_FONT)

for _ in range(6):
    para("", after=0)

p = doc.add_paragraph()
set_run(p.add_run("本文为调研结论与实施计划，不含代码实现。文中代码位置均按 Orca Slicer v2.5.3 标签核对。"),
        size=8.5, color=MUTED, font=HEAD_FONT)

doc.add_page_break()

# ================================================================== 执行摘要
h1("摘要", "结论先行")

rich([
    ("结论：该功能可实现，且不需要修改 Orca。", True, RED),
    ("真正的工作量不在“生成一个圆柱销”——那只是十几行几何代码；难点集中在三件事：把已拆件的接口变成可计算的平面与插入方向、在脏网格上稳定地做布尔、把公差与打印方向固化成可复用参数。按推荐路线，先做命令行原型验证，再补交互界面，可以在不 fork 任何切片软件的前提下交付可用工具。", False, BODY),
], after=8)

callout("核心判断", [
    "可行性：可行，中等复杂度。销钉几何简单，风险集中在接口识别与布尔健壮性。",
    "推荐方案：Python 几何内核（trimesh + manifold3d）做算法，Blender 插件做交互；不 fork Orca / Bambu Studio。",
    "默认结构：A/B 两侧各挖盲孔 + 销钉单独打印（沿用 Orca 的 Dowel 策略）；“销并入 B”作为可选项。",
    "下一步：一周内完成 3 组 P0 实验（原生切割对照、26 件接口平面度统计、公差试件），据此决定是否支持曲面接口。",
])

h2("0.1", "四个关键发现")

numbered(1, "Orca 的销钉并不是“自动生成”。源码中 CutConnectorMode::Auto 仍标注为 WIP，选择入口被注释掉（GLGizmoCut.cpp:2460–2463）；实际流程是“摆好切面 → 在切面上手动点选位置 → 切割时同步生成”。也就是说，“自动布局”这部分没有现成实现可以直接照搬。", "“自动”名不副实。")
numbered(2, "process_connector_cut() 把连接件按切面切成两段，分别作为负零件并入上下两件；Dowel 类型还会额外克隆出一个实体对象（名称带 -Dowel-）。这个取舍值得继承：布尔只做减法，销钉可以按最优方向单独打印。", "销钉是“两孔 + 独立件”，不是公母一体。")
numbered(3, "Orca 的输入是一个封闭实体加一个用户摆放的平面，切完自动封盖；已拆件的接口是既成事实，不能重切，只能推断或指定，而且很可能不是平面。", "已拆件缺的不是销钉，是“切面”。")
numbered(4, "Orca 与 Bambu Studio 均为 AGPL-3.0。参考思路没有问题；把代码直接搬进闭源产品会触发开源义务，需要用 clean-room 方式重写。", "许可需要提前确认。")

h2("0.2", "需求覆盖对照")

make_table(
    ["你提出的问题", "对应章节", "一句话结论"],
    [
        ("Orca 相关功能与代码模块定位", "第二章", "CutUtils / GLGizmoCut / Model.hpp 三处，数据模型与几何策略可复用，C++ 模块不建议移植"),
        ("手动指定切面并生成销钉的难点与路径", "第三章", "五条接口识别路径；默认“接触面自动检测 + 三点回退”，难点是共向约束与布尔"),
        ("需要的输入模型数据", "第四章", "模型对、接口（点+法向或接触面）、销钉参数、工艺参数四类，共 20 余项"),
        ("可能实现方式及对比", "第五章", "五个候选；推荐“Python 内核 + Blender 交互”组合"),
        ("风险、限制与分阶段建议", "第六、七章", "8 项主要风险；P0→P3 四阶段，先验证平面度再决定曲面支持"),
        ("是否可实现 / 推荐方案 / 下一步", "摘要 + 第八章", "可实现；独立工具路线；本周三项实验"),
    ],
    widths=[5.0, 2.6, 8.8],
    font_size=8.8,
)

# ================================================================== 一、背景
h1("一、", "背景与问题定义")

h2("1.1", "场景")
para("目标模型是一件已拆分好的手办：26 个 STL 零件，整体约 328×185×294 mm，整件约 25 万三角面、含 10 个分离壳体；打印参数为 PLA、0.2 mm 层高、2 层墙、15% 填充。零件之间的接口是拆分时形成的既成曲面或平面，切片软件只负责“分开”，不生成任何连接结构。")
para("需求是在手臂与身体的连接处增加可插入的销钉，使装配后不错位、可反复拆装，并且不改变模型外表面。用户希望参考 Bambu Studio / Orca 中“切割时生成连接件”的能力，把它用到“已经拆好、不能重切”的模型上。")

h2("1.2", "与 Orca 原生流程的本质差异")
make_table(
    ["维度", "Orca / Bambu 原生切割", "已拆件加销钉"],
    [
        ("输入", "一个封闭实体", "两个已分离实体，可能多壳体、含开放边"),
        ("切面", "用户摆放的无限平面，必然贯穿实体", "未知，需推断或指定，可能不贯穿、不是平面"),
        ("切后处理", "cut_mesh 自动对截面轮廓封盖，得到新平面", "接口已存在，不能重切，否则改变外形与配合"),
        ("销轴方向", "切面法线即销轴，天然统一", "需自行确定，且多销钉必须共向"),
        ("布尔类型", "平面切 + 负零件减材", "任意实体布尔，需处理共面与薄壁"),
        ("可逆性", "参数保留，可回退重切", "直接改网格，必须保留原件、另存输出"),
    ],
    widths=[2.8, 6.6, 7.0],
    font_size=8.8,
    first_col_bold=True,
)
caption("表 1  原生切割流程与已拆件场景的差异")

h2("1.3", "目标与非目标")
para("目标：", bold=True, after=2)
bullet("在不重切模型的前提下，为一对已拆件生成严格对齐的销孔与销钉；", bold_prefix="G1  ")
bullet("支持手动指定接口（三点、刷选、数值），并能在件处于装配位时自动识别接触面；", bold_prefix="G2  ")
bullet("参数化控制直径、深度、间隙、数量与布局，参数可保存复用；", bold_prefix="G3  ")
bullet("输出可直接打印的 STL，且原始文件只读、不被覆盖。", bold_prefix="G4  ")
para("非目标（第一期不做）：", bold=True, before=6, after=2)
bullet("整件自动拆件（auto-parting）与分件方案优化；", bold_prefix="N1  ")
bullet("打印摆放、支撑与材料用量优化；", bold_prefix="N2  ")
bullet("螺纹、卡扣、铰链等复杂连接结构；", bold_prefix="N3  ")
bullet("修改或二次分发 Orca / Bambu Studio。", bold_prefix="N4  ")

h2("1.4", "术语")
make_table(
    ["术语", "含义"],
    [
        ("销钉 / 销", "圆柱或锥台形的定位销，插入两件的对应孔中限制相对位移"),
        ("盲孔", "不穿透零件的孔；本方案默认两侧各打一个盲孔，中间由销钉连接"),
        ("单边间隙 c", "孔径与销径之差的一半；决定装配松紧"),
        ("过切（overlap）", "切削体越过接口平面的那一小段（0.05–0.1 mm），用于避免共面布尔退化"),
        ("插入方向", "装配时两件相对运动的方向；所有销钉轴线必须与之平行"),
    ],
    widths=[3.4, 13.0],
    font_size=8.8,
    first_col_bold=True,
)
caption("表 2  术语约定")

# ================================================================== 二、Orca
h1("二、", "Orca / Bambu 的实现调研")

h2("2.1", "调研方法")
para("以 OrcaSlicer v2.5.3 标签为准，逐文件核对切割与连接件相关实现；同时对照 Bambu Studio master 的同名模块，确认二者同源关系。截图中的参数面板用于反推 UI 字段与内部变量的对应关系。")
para("说明：本调研为静态代码阅读与界面比对，未编译运行 Orca；文中所引行号以 v2.5.3 标签为准，后续版本可能变动。", size=9.5, color=MUTED)

callout("关于截图中的软件", [
    "截图的界面（Bambu Lab A2L 机型、项目耗材列表、拆分/对开面板）来自 Bambu Studio；“连接件”面板中的四个类型是插销 / 销钉 / 按扣 / 螺纹，对应 Bambu 的 CutConnectorType{Plug, Dowel, Snap, Thread}。",
    "Orca 2.5.3 的枚举只有 Plug / Dowel / Snap 三项，没有螺纹；其余切割与连接件代码结构一致。两者都源自 PrusaSlicer，均以 AGPL-3.0 发布。",
])

h2("2.2", "功能链路")
para("Orca / Bambu 的“切割 + 连接件”是五步链路：")
numbered(1, "选中对象进入切割，摆放平面（位置 + 绕法线旋转）。")
numbered(2, "在切面上点选位置添加连接件，设置类型（插销/销钉/按扣）、样式（棱柱/锥台）、形状（三角/方/六边/圆）、尺寸与公差。")
numbered(3, "确认后连接件转为负零件（NEGATIVE_VOLUME），并在 ModelVolume::cut_info 中记录类型与公差。")
numbered(4, "执行切割：平面切 + 封盖；负零件按切面分半并入上、下两件；Dowel 额外生成独立实体对象。")
numbered(5, "结果：A/B 各带孔，销钉成为第三个对象，可直接单独打印。")

h2("2.3", "代码模块定位")
make_table(
    ["文件", "关键符号", "职责", "可复用性"],
    [
        ("libslic3r/CutUtils.hpp/.cpp", "perform_with_plane()\nperform_by_contour()\napply_tolerance()\nprocess_connector_cut()",
         "平面切割主流程；连接件分半、公差缩放、生成独立销钉对象", "高（逻辑可照搬）"),
        ("libslic3r/Model.hpp", "CutConnectorType\nCutConnectorStyle\nCutConnectorShape\nCutConnector\nModelVolume::CutInfo",
         "连接件的数据结构：位置、旋转、半径、高度、公差、类型", "高（可映射为 JSON）"),
        ("GUI/Gizmos/GLGizmoCut.cpp", "get_connector_mesh()\napply_cut_connectors()\nadd_connector()\nput_connectors_on_cut_plane()\nis_outside_of_cut_contour()",
         "单位原语生成、缩放放置、鼠标拾取、随面投影、合法性校验", "中高（思路可借鉴）"),
        ("libslic3r/TriangleMeshSlicer.cpp", "cut_mesh(..., caps=true)",
         "按平面切三角面并对截面轮廓封盖，输出两个封闭实体", "中（可用库替代）"),
        ("libslic3r/MeshBoolean.*", "cgal::minus / plus / intersect",
         "CGAL 布尔运算，切割与负零件减材的底层", "低（C++/CGAL 绑定重）"),
        ("GUI/Gizmos/GLGizmoMeshBoolean.cpp", "对象间布尔（并/交/差）",
         "可把独立销钉并入某一零件", "中（交互参考）"),
    ],
    widths=[4.0, 5.0, 5.6, 1.8],
    font_size=8.0,
)
caption("表 3  切割与连接件相关代码模块（OrcaSlicer v2.5.3）")

h2("2.4", "关键实现细节")
para("把源码拆开看，真正值得复用的只有六件事：")
numbered(1, "cut_mesh(..., triangulate_caps = true)（TriangleMeshSlicer.cpp:2462）逐三角面求交，再对截面轮廓三角化封盖，输出两个封闭实体。封盖是“切完还能打印”的前提。", "平面切割与封盖：")
numbered(2, "get_connector_mesh()（GLGizmoCut.cpp:4104）只生成半径 1、高 1 的圆柱、锥台或卡扣；真实尺寸由 scale_transform(radius, radius, height) 施加（apply_cut_connectors，GLGizmoCut.cpp:4138）。", "连接件是单位原语：")
numbered(3, "apply_tolerance()（CutUtils.cpp:25）给 X/Y 缩放加 radius_tolerance、Z 加 height_tolerance，于是孔比销大一圈、深一截。公差不是建模出来的，是缩放出来的。", "公差靠缩放：")
numbered(4, "process_connector_cut()（CutUtils.cpp:100）把连接件在切面上下各切一段；常量 CONNECTOR_HOLE_OVERLAP = 0.05（CutUtils.hpp:16）让孔越过切面 0.05 mm，避免与封盖面产生零厚度布尔。", "分半与过切：")
numbered(5, "Dowel + Prism 时执行 connector.height *= 2（GLGizmoCut.cpp:3525），因为销钉要跨两侧，每侧深度等于高度的一半。截图里“深度 3.00 mm”对应内部高度参数，Dowel 在应用前翻倍，总长 6 mm。", "销钉高度翻倍：")
numbered(6, "is_outside_of_cut_contour()（GLGizmoCut.cpp:3257）把销钉底面多边形投到切面，用裁剪器判断是否完全落在截面轮廓内；put_connectors_on_cut_plane()（GLGizmoCut.cpp:503）在移动切面时把已放置的销钉沿法线投影回平面。", "位置校验与随面移动：")

h2("2.5", "三个必须澄清的事实")
make_table(
    ["常见误解", "源码事实", "对我们的影响"],
    [
        ("切割后会自动排布销钉", "Auto 模式未实现，入口被注释（2460–2463），只能手动点选", "自动布局要自己写，这是主要增量"),
        ("支持任意曲面切割", "只有单一平面；截面轮廓用于校验销钉是否在实体内", "曲面接口需自行处理（见 3.2、3.5）"),
        ("销钉会长在零件上", "Dowel 永远是独立对象，两侧只做减材；Plug/Snap 才是一体成型", "默认沿用“两孔 + 独立销”，更稳、更好打印"),
    ],
    widths=[4.0, 8.0, 4.4],
    font_size=8.6,
)
caption("表 4  三个需要纠正的预期")

h2("2.6", "可复用性评估")
make_table(
    ["对象", "复用方式", "评级"],
    [
        ("连接件参数模型（位置/半径/高度/公差/类型）", "直接映射为工具的 JSON 参数结构", "直接复用"),
        ("单位原语 + 缩放 + 公差 + 过切的几何策略", "照搬思路，用 trimesh / manifold3d 重写", "直接复用"),
        ("截面轮廓内合法性校验", "用截平面多边形 + 内缩距离替代裁剪器", "思路复用"),
        ("平面切割与封盖", "改用库函数（截面 + 三角化），或直接不做切割", "部分复用"),
        ("CGAL 布尔与 wxWidgets/ImGui 界面", "不移植；改用 manifold3d 与 Blender/独立 GUI", "不复用"),
    ],
    widths=[6.4, 8.0, 2.0],
    font_size=8.6,
)
caption("表 5  复用性判断")

h2("2.7", "许可提示")
para("Orca Slicer 与 Bambu Studio 均采用 AGPL-3.0。阅读源码、理解算法、按行为重写（clean-room）没有问题；直接复制代码到闭源产品或网络服务，会触发 AGPL 的源码开放义务。建议：只参考参数与行为，不复制实现；如未来要商业化分发，提前做法务确认。")

# ================================================================== 三、技术分析
h1("三、", "已拆件场景的技术分析")

h2("3.1", "三个本质困难")
para("把 Orca 的流程套到已拆件上，会立刻遇到三个错位：")
bullet("Orca 的平面由用户摆放且必然贯穿实体；已拆件的接口面是既成事实，可能只是局部接触，甚至是一条窄带。", bold_prefix="平面未知。")
bullet("Orca 切完会封盖并丢弃原面；已拆件一旦重切，外形和配合都会变，等于把别人的拆分结果作废。", bold_prefix="不可重切。")
bullet("拆分工具产出的 STL 常有多壳体、重复面、非流形边与自交；布尔运算对这些非常敏感。", bold_prefix="网格更脏。")

h2("3.2", "接口识别的五条路径")
make_table(
    ["方法", "输入", "精度", "自动化", "适用与风险"],
    [
        ("双件接触检测", "两件处于装配位", "高（真实接触面）", "全自动",
         "对贴合面最准；间隙大或未装配时失效，需先配准"),
        ("三点拾取", "用户在接口上点 3 点", "中", "手动",
         "最通用；曲面会有误差，适合作为兜底"),
        ("面片刷选 + 拟合", "刷选一片接口面", "高", "半自动",
         "有平坦区域时最好；刷选成本高"),
        ("边界环拟合", "零件开口边界", "高", "自动",
         "仅适用于未封盖的拆件；多数成品件已封盖"),
        ("数值输入", "平面上一点 + 单位法向", "精确", "手动",
         "可复现、可批量；需要知道坐标，适合工程化场景"),
    ],
    widths=[3.0, 3.4, 3.0, 1.8, 5.2],
    font_size=8.4,
)
caption("表 6  接口定义方式对比")

callout("推荐策略", [
    "默认走“双件接触检测”：对 A 的顶点在 B 上做最近点查询，距离小于阈值（0.2 mm）的点构成接触集；对其做 PCA，最小特征值方向即法线，残差 RMS 作为平面度指标。",
    "检测失败或残差过大时，回退到“三点拾取”，由用户在接口上点三个点；批量处理时改用“数值输入”，保证可复现。",
])

h2("3.3", "平面度判定")
para("对接触点集做 PCA，得到三个特征值 λ1 ≥ λ2 ≥ λ3；法线取 λ3 对应的特征向量，平面度用点到拟合平面的残差衡量：RMS = sqrt(mean(d_i²))。建议判据：RMS < 0.1 mm 且 95 分位 < 0.2 mm 视为平面；否则按“局部平面 + 统一插入方向”处理，或提示用户改用三点指定。")
para("如果接口是台阶、止口或插接结构，平面拟合会给出很大的残差，这时不应强行套平面，而应转为“局部平面”模式：只在用户指定的局部区域内取接触点拟合小平面，销钉沿该平面的法线布置。")

h2("3.4", "销钉几何与配合设计")
para("推荐默认采用“两侧盲孔 + 独立销钉”（图 1）：A、B 各挖一个盲孔，销钉单独打印后插入。这样布尔只做减法，销钉可以卧打（轴线平行于层面），强度最高；坏了也能换。")
doc.add_picture(os.path.join(ASSETS, "peg_section.png"), width=Cm(16.2))
caption("图 1  销钉配合剖面与销钉单件尺寸定义（间隙已放大绘制）")

make_table(
    ["参数", "建议值", "说明"],
    [
        ("公称直径 d", "FDM 3–5 mm；SLA 1.5–3 mm", "不小于 4×喷嘴直径；细长销易断"),
        ("单侧有效深度 L", "1.0–1.5 d", "Orca 默认 3 mm 深 / 2.5 mm 径 ≈ 1.2 d"),
        ("单边间隙 c", "FDM 0.15–0.20 mm；SLA 0.05–0.10 mm", "宁松勿紧；0.1 mm 过盈在 FDM 上通常装不进"),
        ("孔深余量", "0.2 mm", "避免销端顶死导致两件合不拢"),
        ("导入倒角", "0.4 mm × 45°", "销与孔口都倒角，装配更顺"),
        ("锥度（可选）", "0.5–1°", "对应 Orca 的 Frustum 样式，便于导入"),
        ("数量", "小件 2；大件 3–4", "两点定轴，第三点防转"),
        ("间距 / 边距", "≥ 3 d / ≥ 1.5 d", "防止孔间连肉、孔边破面"),
    ],
    widths=[3.2, 6.6, 6.6],
    font_size=8.6,
    first_col_bold=True,
)
caption("表 7  销钉与孔的参数建议")

h2("3.5", "装配几何约束（最容易被忽略）")
bullet("多根销钉必须平行于同一个插入方向，否则无法同时插入。曲面接口也应统一取一个主方向，而不是每根销各自沿局部法线。", bold_prefix="共向约束：")
bullet("孔必须是直孔或单锥孔，不能有倒扣；锥度方向要一致。", bold_prefix="直孔约束：")
bullet("孔壁到外表面至少留 1.2 mm（FDM 约 3 圈墙），不足时改小 d 或移动孔位。", bold_prefix="壁厚约束：")
bullet("中空件要沿销轴做射线检测，确认孔不会突然打通内腔、或只留一层薄皮。", bold_prefix="空腔约束：")
bullet("插入路径上不能有其他凸起或错位，否则销还没到位两件就顶住了。", bold_prefix="干涉约束：")

h2("3.6", "布尔与网格健壮性")
para("布尔是这类工具最容易翻车的地方，尤其是两个件的接口面天然共面。建议按以下顺序处理：")
numbered(1, "合并重复顶点、删除重复面、统一法线，并检测非流形边与自交；不修复就直接布尔，失败率很高。", "预处理：")
numbered(2, "孔与销的切削体越过接口 0.05–0.1 mm，避免切削体端面与接口面共面导致零厚度结果。", "过切：")
numbered(3, "优先 manifold3d（速度快、对流形输入保证流形输出），其次 Blender 的 Exact 布尔，最后才考虑 CGAL。", "引擎：")
numbered(4, "布尔失败时不要静默输出破面，而是降级为“输出孔位标记 + 独立销钉”，让用户手工处理。", "兜底：")
numbered(5, "输出必须满足 0 开放边、0 自交，体积变化与理论挖孔体积吻合（误差 5% 以内）。", "验收：")

h2("3.7", "打印工艺约束")
bullet("销轴越接近平行于层面越强；竖直打印的销钉靠层间结合，受弯即断。独立销钉应卧打。", bold_prefix="层向：")
bullet("水平孔顶部容易塌陷；d > 6 mm 时建议泪滴孔或加支撑。", bold_prefix="塌陷：")
bullet("PETG/ABS 孔径会偏小 0.1–0.2 mm，需按材料做补偿；树脂件则要防过固化导致孔径缩小。", bold_prefix="收缩：")
bullet("装配手感以“能插入、无明显旷量”为准，不要追求过盈配合。", bold_prefix="手感：")

# ================================================================== 四、输入数据
h1("四、", "输入数据规格")

h2("4.1", "处理流程")
doc.add_picture(os.path.join(ASSETS, "pipeline.png"), width=Cm(16.2))
caption("图 2  单对零件的处理流水线")

h2("4.2", "输入参数清单")
make_table(
    ["类别", "参数", "含义 / 取值", "默认"],
    [
        ("模型", "part_a / part_b", "两个网格文件（STL/3MF/OBJ），单位 mm，同一装配坐标系", "—"),
        ("模型", "units / transform", "单位与实例变换；缺失时按 mm 处理并告警", "mm"),
        ("接口", "mode", "auto_contact / three_point / face_paint / numeric", "auto_contact"),
        ("接口", "plane_point", "平面上一点（世界坐标）", "接触面质心"),
        ("接口", "plane_normal", "单位法向，由 A 指向 B", "PCA 最小特征向量"),
        ("接口", "planarity_rms", "平面度残差（只读输出）", "—"),
        ("销钉", "type", "cylinder / frustum", "frustum"),
        ("销钉", "diameter", "公称直径 d（mm）", "3.0（FDM）"),
        ("销钉", "depth", "单侧有效深度 L（mm）", "3.0"),
        ("销钉", "count", "数量", "2"),
        ("销钉", "layout", "auto / manual / ring", "auto"),
        ("销钉", "axis", "plane_normal / custom", "plane_normal"),
        ("销钉", "clearance", "单边间隙 c（mm）", "0.18"),
        ("销钉", "depth_clearance", "孔深余量（mm）", "0.2"),
        ("销钉", "chamfer", "导入倒角（mm × °）", "0.4 × 45°"),
        ("销钉", "edge_margin", "孔心到截面边界最小距离", "≥ 1.5 d"),
        ("销钉", "min_spacing", "销钉中心距", "≥ 3 d"),
        ("工艺", "process", "FDM / SLA", "FDM"),
        ("工艺", "layer_height / nozzle", "层高与喷嘴直径，用于最小特征校验", "0.2 / 0.4"),
        ("工艺", "material", "PLA / PETG / ABS / 树脂，用于收缩补偿", "PLA"),
        ("输出", "out_dir / keep_original", "输出目录；原件只读", "true"),
    ],
    widths=[1.8, 4.0, 7.6, 3.0],
    font_size=8.0,
    first_col_bold=False,
)
caption("表 8  输入参数规格（可作为工具的参数 schema）")

h2("4.3", "输出物")
bullet("part_a_with_holes.stl / part_b_with_holes.stl（带盲孔的两件）", bold_prefix="默认：")
bullet("dowel_d3_l3.stl（独立销钉，按数量复制）", bold_prefix="附带：")
bullet("report.json（接口平面、残差、孔位、体积变化、闭合性检查）", bold_prefix="校验：")
bullet("原始文件不修改，所有输出写入新目录。", bold_prefix="安全：")

# ================================================================== 五、方案对比
h1("五、", "实现方案对比")

h2("5.1", "五个候选")
make_table(
    ["方案", "形态", "主要优点", "主要缺点"],
    [
        ("A 复用原生切割", "在 Orca/Bambu 中合并两件→重切→加销钉", "零开发；流程成熟；立即可验证", "要求接口是平面；会改变原接口；每件手工操作"),
        ("B Fork Orca/Bambu", "在切片器里加“已拆件加销钉”模式", "界面与生态现成；用户体验统一", "C++/CGAL/wxWidgets 构建重；AGPL；上游迭代快"),
        ("C Python 内核", "trimesh + manifold3d 的库/命令行", "开发快；可批量；易测试；跨平台", "无交互；脏网格需自己做修复"),
        ("D Blender 插件", "bpy + Exact 布尔 + 面板", "三维拾取现成；可视化好；用户已装 Blender", "依赖 Blender；分发受限于 Blender 版本"),
        ("E Web 应用", "three.js + manifold-3d WASM", "免安装；易分享；交互好", "大模型加载慢；文件 IO 与隐私顾虑；开发量最大"),
    ],
    widths=[3.0, 4.6, 4.4, 4.4],
    font_size=8.4,
    first_col_bold=True,
)
caption("表 9  候选方案")

callout("补充：今天就能用的零代码兜底", [
    "如果只想先验证手臂这一处接口，不必等工具：在 Bambu Studio 中给 A 添加一个圆柱形“负零件”（直径 3 mm、高 3.1 mm，轴线对准插入方向，端面高出接口面 0.1 mm 作为过切），挖出盲孔；再把同一个圆柱以完全相同的坐标加到 B 作为普通零件，形成公母配合。",
    "两件的圆柱必须使用同一组坐标与旋转，才能保证对中。这只是快速验证公母配合；正式方案仍建议“两孔 + 独立销”，间隙更好控制、销钉也更好打印。该方法对曲面接口同样有效，缺点是每处接口都要手工摆一次，26 个件不现实。",
])

h2("5.2", "对比矩阵")
make_table(
    ["方案", "开发成本", "布尔鲁棒性", "交互体验", "批量能力", "分发能力", "许可风险"],
    [
        ("A 复用原生切割", "极低", "高", "中", "低", "低", "无"),
        ("B Fork 切片器", "高", "高", "高", "中", "中", "高（AGPL）"),
        ("C Python 内核", "中", "高", "低", "高", "高", "低"),
        ("D Blender 插件", "中", "中高", "高", "中", "中", "低"),
        ("E Web 应用", "高", "中", "高", "高", "高", "低"),
    ],
    widths=[3.4, 2.2, 2.4, 2.2, 1.9, 2.1, 2.2],
    font_size=8.4,
    first_col_bold=True,
    align_center=[1, 2, 3, 4, 5, 6],
)
caption("表 10  对比矩阵（按列语义阅读：开发成本越低越好，其余越高越好）")

h2("5.3", "推荐组合")
rich([
    ("推荐：C + D。", True, RED),
    ("用 Python 做几何内核（接口识别、销钉生成、布尔、校验），先以命令行跑通并积累测试集；交互层做成 Blender 插件，复用现成的三维拾取与显示，用户不必学新软件。A 只作为 P0 阶段的对照实验，用来快速判断“现有工具能覆盖多少比例”。", False, BODY),
])
para("这样拆分的理由是：算法与界面解耦。内核可以独立测试、批量跑、将来换 Web 或独立 GUI 都不用重写；Blender 插件只是薄薄一层，负责“让用户指一下接口在哪”。")

h2("5.4", "为什么不 fork Orca")
numbered(1, "Cut 的数据模型假定“单对象 + 一个平面 + 可重切”，与“两个已拆件 + 既成接口”根本不匹配。要支持新场景，核心管线仍得重写，能省的只有界面外壳。", "功能落点不在现成模块里。")
numbered(2, "CGAL、Boost、wxWidgets、Eigen 等依赖众多，Windows 下全量编译与调试成本高；为一个小功能维护整套构建不划算。", "构建成本高。")
numbered(3, "分发即触发 AGPL 源码开放义务，商业化路径受限。", "许可约束。")
numbered(4, "上游版本迭代快，切割模块改动频繁，补丁长期跟进成本高。", "维护负担。")

# ================================================================== 六、风险
h1("六、", "风险与限制")

h2("6.1", "风险清单")
make_table(
    ["风险", "类别", "可能性", "影响", "应对"],
    [
        ("接口不是平面，平面拟合误差大", "技术", "高", "中", "局部平面模式；统一插入方向；P0 先统计 26 件的平面度分布"),
        ("布尔失败、产生破面或非流形", "技术", "中", "高", "网格预处理 + 过切 + manifold3d；失败降级为孔位标记"),
        ("薄壁处打孔穿透外表面", "技术", "中", "中", "壁厚射线检测；自动缩小 d 或沿截面内缩方向移位"),
        ("多销钉方向冲突，装不进去", "技术", "中", "高", "强制共向；装配路径干涉检查；预览时高亮"),
        ("公差与打印机不匹配", "工艺", "高", "中", "参数化 + 材料库；P0 打九宫格试件标定"),
        ("原模型被覆盖或损坏", "数据", "中", "高", "输入只读；输出另存；批量前备份"),
        ("零件不在装配位，接触检测失效", "数据", "中", "高", "进入前做包围盒重叠检查；不一致则要求先配准"),
        ("AGPL 传染", "法律", "中", "高", "clean-room 重写；不复制源码；商业化前法务确认"),
    ],
    widths=[5.4, 1.8, 2.0, 1.8, 5.4],
    font_size=8.2,
    align_center=[1, 2, 3],
)
caption("表 11  风险与应对")

h2("6.2", "能力边界")
bullet("不解决“零件怎么拆”——只处理已经拆好的件；", bold_prefix="边界：")
bullet("不支持曲面自适应销钉阵列（第一期），曲面接口只做“局部平面 + 统一方向”；", bold_prefix="边界：")
bullet("不做自动配准；如果两件不在装配位，需要先手工对齐或提供变换矩阵；", bold_prefix="边界：")
bullet("不做装配仿真与力学分析，强度靠经验参数与试件验证。", bold_prefix="边界：")

# ================================================================== 七、实施
h1("七、", "分阶段实施建议")

h2("7.1", "路线图")
make_table(
    ["阶段", "目标", "主要产出", "工作量级", "通过标准"],
    [
        ("P0 验证", "判断值不值得做、先做哪种接口", "3 组实验报告 + 决策结论", "小（1 周）", "平面接口占比、公差表、原生流程覆盖率"),
        ("P1 内核", "跑通单对零件的完整链路", "命令行原型：三种接口输入、圆柱/锥台销、双孔+独立销", "中（1–2 周）", "10 对真实接口成功率 ≥ 80%，单对 < 30 s"),
        ("P2 交互", "让非工程用户能用", "Blender 插件：选面/三点、预览、冲突高亮、批量队列", "中（1–2 周）", "不看文档能完成一次加销钉"),
        ("P3 增强", "覆盖更多结构与工艺", "自动布局、螺纹/卡扣、材料公差库、3MF 互通", "大（3 周+）", "按需定义"),
    ],
    widths=[2.0, 4.2, 5.2, 2.0, 3.0],
    font_size=8.4,
    first_col_bold=True,
)
caption("表 12  分阶段路线图")

h2("7.2", "P0 三个实验")
make_table(
    ["编号", "实验", "做法", "要看的结果"],
    [
        ("E1", "原生切割对照", "选 2 对平面接口的件，在 Bambu/Orca 中合并→重切→加销钉，记录耗时与效果", "现有工具能覆盖多少？重切后外形变化能否接受？"),
        ("E2", "接口平面度统计", "脚本对 26 件的相邻件做接触检测与 PCA，输出残差分布（不改模型）", "RMS < 0.1 mm 的接口占比；是否需要曲面支持"),
        ("E3", "公差试件", "打 d=3/4/5 × c=0.10/0.15/0.20 的九宫格试件，手工装配", "每种组合的插入力与旷量；确定默认公差表"),
    ],
    widths=[1.2, 3.2, 7.4, 4.6],
    font_size=8.4,
    align_center=[0],
)
caption("表 13  P0 实验设计")

callout("决策点 D1（P0 结束）", [
    "若 ≥ 70% 的接口平面度 RMS < 0.1 mm：先做平面版，P1 只支持平面接口，曲面留到 P3。",
    "若平面接口不足 50%：P1 就要引入“局部平面 + 统一插入方向”，并优先做可视化选面。",
    "若 E1 显示原生切割已能覆盖大部分件：把项目降级为“半自动辅助工具”，只在原生流程失效时介入。",
])

h2("7.3", "验收标准")
make_table(
    ["维度", "标准"],
    [
        ("几何", "输出网格 0 开放边、0 自交；挖孔体积与理论值误差 ≤ 5%"),
        ("配合", "手工可插入；轴向旷量 < 0.2 mm；3 次拆装后不松动"),
        ("覆盖", "P1 在 10 对真实接口上成功率 ≥ 80%"),
        ("性能", "单对 25 万面模型处理时间 < 30 s（不含渲染）"),
        ("安全", "原始文件零修改；所有输出可追溯到参数报告"),
    ],
    widths=[3.0, 13.4],
    font_size=8.6,
    first_col_bold=True,
)
caption("表 14  验收标准")

# ================================================================== 八、结论
h1("八、", "结论与下一步")

h2("8.1", "结论")
rich([
    ("该功能可以实现，且不需要改动 Orca。", True, RED),
    ("它不是一个“几何难题”，而是一个“工程化难题”：销钉本身是圆柱/锥台，代码量很小；真正决定成败的是接口能不能被稳定识别、布尔能不能在脏网格上收敛、公差能不能被固化下来。", False, BODY),
])
para("推荐方案：以 Python（trimesh + manifold3d）实现几何内核，以 Blender 插件承载交互；默认采用“两侧盲孔 + 独立销钉”，把“销并入零件”作为可选。先用命令行在真实零件上跑通，再补界面。不 fork Orca，不复制 AGPL 代码。")
para("预期收益：一次开发，后续每件模型都能复用；参数化后，同一套公差可以覆盖同材料、同工艺的所有件。")

h2("8.2", "本周行动清单")
numbered(1, "26 个件是否处于装配坐标系（看包围盒是否互相重叠）；若不是，先解决配准。", "确认前提：")
numbered(2, "跑 E2：统计 26 件的接口平面度分布，产出直方图与最差的 5 个接口。", "先量后做：")
numbered(3, "跑 E1：挑 2 对平面接口，用原生切割做对照，记录耗时、外形变化与装配手感。", "对照实验：")
numbered(4, "打 E3 九宫格试件，确定 d、c 的默认值。", "标定公差：")
numbered(5, "依据 D1 的结论，决定 P1 是否包含曲面接口，再排开发。", "定范围：")
para("如果只想先解决手臂这一处：用上面的零代码兜底流程，10 分钟就能验证“d3×L3、间隙 0.15”这套参数在你机器上是否合适。", before=4)

h2("8.3", "需要你确认的问题")
make_table(
    ["问题", "为什么重要"],
    [
        ("26 个件是装配位还是已摊平在打印板？", "决定能否用“接触面自动检测”，否则要先做配准"),
        ("接口以平面切割为主，还是曲面/插接结构为主？", "决定 P1 的范围与工作量"),
        ("工具是自用，还是要分发给别人或商业化？", "决定形态（插件/独立软件/Web）与许可策略"),
        ("打印工艺是 FDM 还是光固化？", "决定最小销径、间隙与材料补偿"),
    ],
    widths=[8.0, 8.4],
    font_size=8.6,
)
caption("表 15  待确认事项")

# ================================================================== 附录
h1("附录 A", "代码索引（OrcaSlicer v2.5.3）")
make_table(
    ["符号", "位置", "说明"],
    [
        ("CONNECTOR_HOLE_OVERLAP", "CutUtils.hpp:16", "孔越过切面的过切量，0.05 mm"),
        ("Cut::perform_with_plane", "CutUtils.cpp:316", "平面切割主流程，含连接件分半"),
        ("Cut::perform_by_contour", "CutUtils.cpp:468", "按轮廓切割，支持 dowels_count"),
        ("apply_tolerance", "CutUtils.cpp:25", "按公差缩放连接件，生成更大的孔"),
        ("process_connector_cut", "CutUtils.cpp:100", "连接件按切面分半，Dowel 额外生成实体"),
        ("CutConnectorType", "Model.hpp:262", "Plug / Dowel / Snap（Bambu 另有 Thread）"),
        ("CutConnector", "Model.hpp:320", "位置、旋转、半径、高度、公差、类型"),
        ("ModelVolume::CutInfo", "Model.hpp:857", "连接件标记与公差，随对象序列化"),
        ("cut_mesh", "TriangleMeshSlicer.cpp:2462", "平面切割 + 截面封盖"),
        ("get_connector_mesh", "GLGizmoCut.cpp:4104", "生成单位原语（半径 1、高 1）"),
        ("apply_cut_connectors", "GLGizmoCut.cpp:4138", "缩放并放置为负零件"),
        ("add_connector", "GLGizmoCut.cpp:3914", "鼠标位置反投影到切面，新增连接件"),
        ("put_connectors_on_cut_plane", "GLGizmoCut.cpp:503", "切面移动时把销钉投影回平面"),
        ("is_outside_of_cut_contour", "GLGizmoCut.cpp:3257", "校验销钉是否落在截面轮廓内"),
        ("CutConnectorMode::Auto", "GLGizmoCut.cpp:2460", "WIP，入口被注释，未实现"),
    ],
    widths=[5.0, 4.6, 6.8],
    font_size=8.0,
)
caption("表 A1  关键符号索引")

h1("附录 B", "参考资料")
bullet("OrcaSlicer 源码，tag v2.5.3：github.com/OrcaSlicer/OrcaSlicer（AGPL-3.0）", level=0)
bullet("BambuStudio 源码，master 分支：github.com/bambulab/BambuStudio（AGPL-3.0）", level=0)
bullet("PrusaSlicer 切割与连接件实现（Orca/Bambu 的共同上游）", level=0)
bullet("manifold3d：流形布尔库；trimesh：网格处理与最近点查询", level=0)
bullet("Blender 3.x/4.x Boolean Modifier（Exact 求解器）文档", level=0)

para("")
para("（完）", size=9, color=MUTED, align=WD_ALIGN_PARAGRAPH.CENTER)

out = os.path.join(BASE, "已拆件手办加销钉_可行性调研与实施计划书.docx")
doc.save(out)
print("saved:", out)
