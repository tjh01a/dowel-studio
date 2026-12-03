# -*- coding: utf-8 -*-
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle, Polygon, FancyBboxPatch, FancyArrowPatch

plt.rcParams["font.sans-serif"] = ["Microsoft YaHei", "SimHei"]
plt.rcParams["axes.unicode_minus"] = False

NAVY = "#1F3A5F"
STEEL = "#2F6F8F"
GREY = "#6B7785"
LIGHT = "#EAF1F6"

# ---------------------------------------------------------------- Figure 1
fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(9.8, 4.4), dpi=220,
                               gridspec_kw={"width_ratios": [1.55, 1.0]})

# ---------- panel (a): assembled section
ax1.set_xlim(-3.1, 3.1)
ax1.set_ylim(-2.55, 2.55)
ax1.axis("off")
ax1.add_patch(Rectangle((-2.85, -2.3), 5.7, 2.3, facecolor="#D8E4F0",
                        edgecolor="#9FB3C8", linewidth=1.1, zorder=1))
ax1.add_patch(Rectangle((-2.85, 0.0), 5.7, 2.3, facecolor="#F0E4D6",
                        edgecolor="#C9AE8E", linewidth=1.1, zorder=1))

hw, hd = 0.92, 1.55
ax1.add_patch(Rectangle((-hw, -hd), 2 * hw, hd, facecolor="white",
                        edgecolor="#9FB3C8", lw=0.9, zorder=2))
ax1.add_patch(Rectangle((-hw, 0.0), 2 * hw, hd, facecolor="white",
                        edgecolor="#C9AE8E", lw=0.9, zorder=2))

pw, pl = 0.74, 1.40
ax1.add_patch(Rectangle((-pw, -pl), 2 * pw, 2 * pl, facecolor="none",
                        edgecolor="#A9741F", lw=1.0, ls=(0, (4, 3)), zorder=3))

ax1.plot([-2.85, 2.85], [0, 0], color="#B23A48", lw=1.0, ls=(0, (6, 4)), zorder=4)

ax1.text(-2.65, -2.12, "件 A", fontsize=9.5, color=NAVY, va="bottom")
ax1.text(-2.65, 2.12, "件 B", fontsize=9.5, color="#8A5A2B", va="top")
ax1.text(1.62, 0.30, "接口平面", fontsize=8.6, color="#B23A48", va="bottom")
ax1.annotate("", xy=(2.55, 0.02), xytext=(1.58, 0.28),
             arrowprops=dict(arrowstyle="-", color="#B23A48", lw=0.7))
ax1.annotate("单边间隙 c\n（图上放大）", xy=(hw - 0.02, -0.55), xytext=(1.05, -1.55),
             fontsize=8.6, color="#B23A48",
             arrowprops=dict(arrowstyle="->", color="#B23A48", lw=0.75,
                             connectionstyle="arc3,rad=0.20"))
ax1.annotate("销钉（虚线，插入后位置）", xy=(-pw + 0.02, 1.05), xytext=(-2.70, 1.55),
             fontsize=8.2, color="#A9741F",
             arrowprops=dict(arrowstyle="->", color="#A9741F", lw=0.7,
                             connectionstyle="arc3,rad=-0.18"))
ax1.text(0, -2.48, "(a) 装配剖面：A/B 各为盲孔，销钉为独立零件", fontsize=8.6,
         color=GREY, ha="center")

# ---------- panel (b): dowel part
ax2.set_xlim(-1.55, 1.55)
ax2.set_ylim(-2.55, 2.55)
ax2.axis("off")

bw, bh = 0.46, 1.70
ax2.add_patch(Polygon([(-bw, -bh + 0.22), (-bw + 0.22, -bh), (bw - 0.22, -bh),
                       (bw, -bh + 0.22), (bw, bh - 0.22), (bw - 0.22, bh),
                       (-bw + 0.22, bh), (-bw, bh - 0.22)],
                      closed=True, facecolor="#E9B36A", edgecolor="#A9741F", lw=1.1))

ax2.annotate("", xy=(-bw, 2.02), xytext=(bw, 2.02),
             arrowprops=dict(arrowstyle="<->", color=GREY, lw=0.8))
ax2.text(0, 2.10, "d", fontsize=9.5, color=GREY, ha="center", va="bottom")

ax2.annotate("", xy=(0.95, -bh), xytext=(0.95, bh),
             arrowprops=dict(arrowstyle="<->", color=GREY, lw=0.8))
ax2.text(1.03, 0, "2L", fontsize=9.5, color=GREY, va="center")

ax2.annotate("导入倒角\n0.4×45°", xy=(-bw + 0.10, -bh + 0.10), xytext=(-1.48, -1.92),
             fontsize=8.2, color=NAVY, ha="left",
             arrowprops=dict(arrowstyle="->", color=NAVY, lw=0.7,
                             connectionstyle="arc3,rad=-0.25"))
ax2.text(0, -2.48, "(b) 销钉单件：可按最优方向卧打", fontsize=8.6, color=GREY, ha="center")

plt.tight_layout(pad=0.6)
plt.savefig("peg_section.png", bbox_inches="tight", facecolor="white")
plt.close(fig)

# ---------------------------------------------------------------- Figure 2
fig, ax = plt.subplots(figsize=(9.6, 4.3), dpi=220)
ax.set_xlim(0, 10)
ax.set_ylim(0, 4.6)
ax.axis("off")

steps = [
    ("① 输入", "件 A / 件 B\n（同一装配坐标系）"),
    ("② 接口识别", "接触面自动检测\n三点拾取 / 数值输入"),
    ("③ 方向与平面校验", "平面度残差\n统一插入方向"),
    ("④ 销钉布局", "数量、间距、边距\n薄壁与空腔检查"),
    ("⑤ 布尔运算", "A/B 挖孔\n（可选：销并入 B）"),
    ("⑥ 输出", "STL / 3MF\n闭合性与体积校验"),
]

w, h = 2.62, 1.18
xs = [0.35, 3.62, 6.89]
rows_y = [2.95, 0.95]

for i, (title, body) in enumerate(steps):
    row, col = i // 3, i % 3
    x, y = xs[col], rows_y[row]
    ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle="round,pad=0.02,rounding_size=0.10",
                                facecolor=LIGHT, edgecolor="#9FB3C8", linewidth=1.0))
    ax.text(x + 0.16, y + h - 0.30, title, fontsize=10.2, color=NAVY, fontweight="bold", va="center")
    ax.text(x + 0.16, y + 0.36, body, fontsize=8.6, color="#44515E", va="center", linespacing=1.55)

# row 1: left -> right
for col in range(2):
    y = rows_y[0] + h / 2
    ax.add_patch(FancyArrowPatch((xs[col] + w + 0.05, y), (xs[col + 1] - 0.05, y),
                                 arrowstyle="-|>", mutation_scale=10, color=STEEL, lw=1.0))
# down from 3 to 6
ax.add_patch(FancyArrowPatch((xs[2] + w / 2, rows_y[0] - 0.05), (xs[2] + w / 2, rows_y[1] + h + 0.05),
                             arrowstyle="-|>", mutation_scale=10, color=STEEL, lw=1.0))
ax.text(xs[2] + w / 2 + 0.12, (rows_y[0] + rows_y[1] + h) / 2, "进入下一件", fontsize=8.2, color=GREY)
# row 2: right -> left
for col in range(2):
    y = rows_y[1] + h / 2
    ax.add_patch(FancyArrowPatch((xs[col + 1] - 0.05, y), (xs[col] + w + 0.05, y),
                                 arrowstyle="-|>", mutation_scale=10, color=STEEL, lw=1.0))

ax.text(0.35, 0.30, "任一环节失败均可回退到 ②：重新指定接口，不修改原始文件",
        fontsize=8.6, color="#B23A48")

plt.tight_layout(pad=0.3)
plt.savefig("pipeline.png", bbox_inches="tight", facecolor="white")
plt.close(fig)

print("figures done")
