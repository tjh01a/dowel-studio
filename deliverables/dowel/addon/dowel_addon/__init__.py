# -*- coding: utf-8 -*-
"""
一键加销钉 — Blender 侧边栏工具
在已拆件的两个零件之间自动识别接口、生成对齐的销孔与销钉。
"""
bl_info = {
    "name": "一键加销钉 (Dowel Tool)",
    "author": "WorkBuddy AI",
    "version": (0, 2, 1),
    "blender": (4, 2, 0),
    "location": "3D 视图 > 侧边栏 (N) > 销钉",
    "description": "选中两件，一键在接口处生成销钉与销孔",
    "category": "Object",
}

import bpy
import bmesh
import math
import os
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

OVERLAP = 0.5
WALL = 0.8


# ====================================================================== 几何工具
def log(*a):
    print("[dowel]", *a, flush=True)


def mesh_world_geo(o):
    M = o.matrix_world
    vs = [M @ v.co for v in o.data.vertices]
    polys = [tuple(p.vertices) for p in o.data.polygons]
    return vs, polys


def make_bvh(o):
    vs, polys = mesh_world_geo(o)
    return BVHTree.FromPolygons(vs, polys, all_triangles=False), vs


def sample_verts(vs, n=4000):
    step = max(1, len(vs) // n)
    return vs[::step]


def contact_points(a, b, tol=0.8, n=4000):
    bvh_b, _ = make_bvh(b)
    pts, ds = [], []
    for v in sample_verts(mesh_world_geo(a)[0], n):
        hit = bvh_b.find_nearest(v, tol * 2)
        if hit and hit[3] is not None and hit[3] < tol:
            pts.append(np.array([v.x, v.y, v.z]))
            ds.append(hit[3])
    return (np.array(pts) if pts else np.zeros((0, 3))), ds


def fit_plane(P):
    c = P.mean(axis=0)
    cov = np.cov((P - c).T)
    w, vec = np.linalg.eigh(cov)
    n = vec[:, 0]
    u = vec[:, 2]
    v = vec[:, 1]
    resid = (P - c) @ n
    return c, n, u, v, float(np.sqrt((resid ** 2).mean())), w


def hull2d(uv):
    pts = sorted(set((round(float(p[0]), 4), round(float(p[1]), 4)) for p in uv))
    if len(pts) < 3:
        return []

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lo = []
    for p in pts:
        while len(lo) >= 2 and cross(lo[-2], lo[-1], p) <= 0:
            lo.pop()
        lo.append(p)
    up = []
    for p in reversed(pts):
        while len(up) >= 2 and cross(up[-2], up[-1], p) <= 0:
            up.pop()
        up.append(p)
    return lo[:-1] + up[:-1]


def poly_area(h):
    if len(h) < 3:
        return 0.0
    s = 0.0
    for i in range(len(h)):
        x1, y1 = h[i]
        x2, y2 = h[(i + 1) % len(h)]
        s += x1 * y2 - x2 * y1
    return abs(s) * 0.5


def inside_poly(p, h):
    if len(h) < 3:
        return False
    x, y = p
    inside = False
    j = len(h) - 1
    for i in range(len(h)):
        xi, yi = h[i]
        xj, yj = h[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def dist_to_poly(p, h):
    if len(h) < 3:
        return 0.0
    x, y = p
    best = 1e9
    for i in range(len(h)):
        x1, y1 = h[i]
        x2, y2 = h[(i + 1) % len(h)]
        dx, dy = x2 - x1, y2 - y1
        t = max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy + 1e-12)))
        px, py = x1 + t * dx, y1 + t * dy
        best = min(best, math.hypot(x - px, y - py))
    return best


def is_inside(bvh, pt):
    d = Vector((0.371, 0.642, 0.667)).normalized()
    cnt = 0
    o = pt.copy()
    for _ in range(12):
        hit = bvh.ray_cast(o, d, 300)
        if hit[0] is None:
            break
        cnt += 1
        o = hit[0] + d * 0.02
    return cnt % 2 == 1


def bottom_wall(bvh, p, n, depth, sign):
    origin = p + n * (sign * (depth + 0.02))
    hit = bvh.ray_cast(origin, n * sign, 2.0)
    return 99.0 if hit[0] is None else hit[3]


def lateral_ok(bvh, p, n, u, v, r, depth_mid, sign):
    base = p + n * (sign * min(depth_mid, 1.0))
    for k in range(8):
        ang = k * math.pi / 4
        d = (u * math.cos(ang) + v * math.sin(ang)).normalized()
        hit = bvh.ray_cast(base + d * r, d, WALL + 0.4)
        if hit[0] is not None and hit[3] < WALL:
            return False
    return True


def add_cylinder(p, n, r, length, name, chamfer=0.0):
    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=r, depth=length,
                                        end_fill_type="NGON", location=p)
    o = bpy.context.object
    o.name = name
    o.rotation_mode = "QUATERNION"
    o.rotation_quaternion = n.to_track_quat("Z", "Y")
    if chamfer > 0:
        m = o.modifiers.new("bev", "BEVEL")
        m.width = chamfer
        m.segments = 2
        m.limit_method = "ANGLE"
        m.angle_limit = math.radians(40)
        bpy.ops.object.modifier_apply(modifier=m.name)
    return o


def boolean(obj, cutter, op="DIFFERENCE"):
    m = obj.modifiers.new("bool", "BOOLEAN")
    m.operation = op
    m.solver = "EXACT"
    m.object = cutter
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=m.name)
    bpy.data.objects.remove(cutter, do_unlink=True)


def non_manifold_edges(o):
    bm = bmesh.new()
    bm.from_mesh(o.data)
    n = sum(1 for e in bm.edges if not e.is_manifold)
    bm.free()
    return n


def apply_transform(o):
    if o.parent:
        mw = o.matrix_world.copy()
        o.parent = None
        o.matrix_world = mw
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def decimate(o, target):
    if target and len(o.data.polygons) > target:
        m = o.modifiers.new("dec", "DECIMATE")
        m.ratio = target / len(o.data.polygons)
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier=m.name)


# ====================================================================== 核心流程
def analyze_pair(A, B):
    pts, ds = contact_points(A, B)
    if len(pts) < 30:
        return None
    c, n, u, v, rms, eig = fit_plane(pts)
    va, _ = mesh_world_geo(A)
    vb, _ = mesh_world_geo(B)
    ca = np.array([[p.x, p.y, p.z] for p in va]).mean(axis=0)
    cb = np.array([[p.x, p.y, p.z] for p in vb]).mean(axis=0)
    n = np.array(n)
    if np.dot(n, cb - ca) < 0:
        n = -n
    uv_pts = np.stack([(pts - c) @ u, (pts - c) @ v], axis=1)
    hull = hull2d(uv_pts)
    return {
        "count": len(pts), "center": c, "normal": n, "u": u, "v": v,
        "rms": rms, "area": poly_area(hull), "hull": hull,
    }


def place_pegs(A, B, info, d, L, count):
    r = d / 2.0
    margin = r + 0.9
    nv = Vector(info["normal"].tolist()).normalized()
    cu = Vector(info["u"].tolist())
    cv = Vector(info["v"].tolist())
    c = Vector(info["center"].tolist())
    hull = info["hull"]
    bvh_a, _ = make_bvh(A)
    bvh_b, _ = make_bvh(B)

    us = [p[0] for p in hull]
    vs = [p[1] for p in hull]
    if not us:
        return []
    cands = []
    step = max(0.5, d * 0.3)
    for x in np.arange(min(us), max(us) + 1e-6, step):
        for y in np.arange(min(vs), max(vs) + 1e-6, step):
            if not inside_poly((x, y), hull):
                continue
            if dist_to_poly((x, y), hull) < margin:
                continue
            p = c + cu * float(x) + cv * float(y)
            if not is_inside(bvh_a, p - nv * L) or not is_inside(bvh_b, p + nv * L):
                continue
            if bottom_wall(bvh_a, p, nv, L, -1) < 1.0 or bottom_wall(bvh_b, p, nv, L, +1) < 1.0:
                continue
            if not lateral_ok(bvh_a, p, nv, cu, cv, r, L * 0.5, -1):
                continue
            if not lateral_ok(bvh_b, p, nv, cu, cv, r, L * 0.5, +1):
                continue
            cands.append((p, dist_to_poly((x, y), hull)))

    cands.sort(key=lambda t: -t[1])
    picked = []
    for cand in cands:
        if all((cand[0] - q[0]).length >= d * 1.8 for q in picked):
            picked.append(cand)
        if len(picked) >= count:
            break
    if not picked and cands:
        picked = [cands[0]]
    return picked


def add_dowels(A, B, d, L, clear, count, mode, do_decimate=0):
    decimate(A, do_decimate)
    decimate(B, do_decimate)
    apply_transform(A)
    apply_transform(B)

    info = analyze_pair(A, B)
    if info is None:
        raise RuntimeError("两件之间没有检测到接触面。请确认它们在装配位置、表面贴合。")

    picked = place_pegs(A, B, info, d, L, count)
    if not picked:
        raise RuntimeError(
            f"接触面太小或太薄，放不下 d={d:g}、深 {L:g} 的销钉。\n"
            "可以减小直径/深度，或换一个更厚的接口位置。")

    r = d / 2.0
    hole_r = r + clear
    nv = Vector(info["normal"].tolist()).normalized()
    dowels = []
    positions = []

    for idx, (p, edge) in enumerate(picked):
        cA = p + nv * (OVERLAP - (L + OVERLAP) / 2)
        boolean(A, add_cylinder(cA, nv, hole_r, L + OVERLAP, f"holeA_{idx}"))

        if mode == "PEG":
            total = 2 * L - 0.3
            cp = p + nv * (total / 2 - L)
            peg = add_cylinder(cp, nv, r, total, f"peg_{idx}", chamfer=0.35)
            boolean(B, peg, "UNION")
        else:
            cB = p - nv * (OVERLAP - (L + OVERLAP) / 2)
            boolean(B, add_cylinder(cB, nv, hole_r, L + OVERLAP, f"holeB_{idx}"))
            total = 2 * L - 0.4
            dowel = add_cylinder(p, nv, r, total, f"dowel_{A.name}_{idx+1}", chamfer=0.35)
            dowel.color = (0.95, 0.75, 0.20, 1)
            dowels.append(dowel)
        positions.append((p, edge))

    A.data.calc_loop_triangles()
    B.data.calc_loop_triangles()
    return {
        "info": info, "positions": positions, "dowels": dowels,
        "nm_a": non_manifold_edges(A), "nm_b": non_manifold_edges(B),
        "tris_a": len(A.data.loop_triangles), "tris_b": len(B.data.loop_triangles),
    }


# ====================================================================== 属性
class DowelProps(bpy.types.PropertyGroup):
    d: bpy.props.FloatProperty(name="销钉直径", default=2.2, min=0.8, max=20.0, step=10, precision=2,
                               description="公称直径，孔会比它大 2×间隙")
    l: bpy.props.FloatProperty(name="单侧深度", default=4.0, min=0.5, max=60.0, step=10, precision=2,
                               description="销钉插入每一件的深度")
    clear: bpy.props.FloatProperty(name="单边间隙", default=0.15, min=0.0, max=1.0, step=1, precision=3,
                                   description="孔半径比销半径大这么多；FDM 建议 0.15–0.2")
    count: bpy.props.IntProperty(name="数量", default=2, min=1, max=6)
    mode: bpy.props.EnumProperty(
        name="结构",
        items=[("DOWEL", "双孔 + 独立销", "两件各挖孔，单独打印销钉"),
               ("PEG", "公母一体", "A 挖孔，B 直接长出销")],
        default="DOWEL")
    keep: bpy.props.BoolProperty(name="保留原件", default=True,
                                 description="把原始网格备份到 Dowel_Backup 集合")
    do_decimate: bpy.props.IntProperty(name="减面到", default=0, min=0, max=500000,
                                       description="0 表示不减面；大模型可设 50000")
    status: bpy.props.StringProperty(default="选中两个零件，然后点下面的按钮。")
    last_info: bpy.props.StringProperty(default="")
    last_file: bpy.props.StringProperty(default="")
    export_scope: bpy.props.EnumProperty(
        name="导出范围",
        items=[("VISIBLE", "全部可见", "导出场景里所有可见的网格零件"),
               ("SELECTED", "仅选中", "只导出当前选中的对象")],
        default="VISIBLE")


# ====================================================================== 操作符
class DOWEL_OT_check(bpy.types.Operator):
    bl_idname = "dowel.check"
    bl_label = "检测接口"
    bl_description = "只检测两件的接触面，不修改模型"
    bl_options = {"REGISTER"}

    def execute(self, context):
        sel = [o for o in context.selected_objects if o.type == "MESH"]
        if len(sel) != 2:
            self.report({"ERROR"}, "请正好选中两个网格零件（Shift 点选）")
            return {"CANCELLED"}
        A = sel[0] if sel[1] == context.active_object else sel[1]
        B = context.active_object if context.active_object in sel else sel[1]
        info = analyze_pair(A, B)
        if info is None:
            context.scene.dowel.status = "✗ 没有检测到接触面：请确认两件在装配位、表面贴合。"
            return {"CANCELLED"}
        context.scene.dowel.status = (
            f"✓ 接口正常\n"
            f"A: {A.name}   B: {B.name}\n"
            f"接触点 {info['count']} 个，面积约 {info['area']:.0f} mm²\n"
            f"平面度 RMS {info['rms']:.2f} mm（{'平面' if info['rms'] < 0.15 else '曲面/起伏'}）\n"
            f"法线 ({info['normal'][0]:.2f}, {info['normal'][1]:.2f}, {info['normal'][2]:.2f})"
        )
        return {"FINISHED"}


class DOWEL_OT_add(bpy.types.Operator):
    bl_idname = "dowel.add"
    bl_label = "一键加销钉"
    bl_description = "在选中两件的接口处生成销钉与销孔"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        props = context.scene.dowel
        sel = [o for o in context.selected_objects if o.type == "MESH"]
        if len(sel) != 2:
            self.report({"ERROR"}, "请正好选中两个网格零件（Shift 点选）")
            return {"CANCELLED"}

        active = context.active_object
        if active in sel:
            B = active
            A = sel[1] if sel[0] == active else sel[0]
        else:
            A, B = sel[0], sel[1]

        # 备份
        if props.keep:
            col = bpy.data.collections.get("Dowel_Backup")
            if col is None:
                col = bpy.data.collections.new("Dowel_Backup")
                context.scene.collection.children.link(col)
            for src in (A, B):
                cp = src.copy()
                cp.data = src.data.copy()
                cp.name = src.name + "_backup"
                cp["src_name"] = src.name
                col.objects.link(cp)
                cp.hide_set(True)
                cp.hide_render = True

        try:
            res = add_dowels(A, B, props.d, props.l, props.clear, props.count,
                             props.mode, props.do_decimate)
        except Exception as e:
            props.status = "✗ " + str(e)
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}

        info = res["info"]
        lines = [
            f"✓ 完成：{len(res['positions'])} 根销钉",
            f"A {A.name}（孔） / B {B.name}" + ("（长销）" if props.mode == "PEG" else "（孔）"),
            f"接口：{info['count']} 点，RMS {info['rms']:.2f} mm，面积 {info['area']:.0f} mm²",
        ]
        for i, (p, edge) in enumerate(res["positions"], 1):
            lines.append(f"销 {i}: ({p.x:.1f}, {p.y:.1f}, {p.z:.1f}) 边距 {edge:.1f} mm")
        lines.append(f"网格：A {res['tris_a']} 面 / {res['nm_a']} 非流形边；"
                     f"B {res['tris_b']} 面 / {res['nm_b']} 非流形边")
        if props.mode == "DOWEL":
            lines.append(f"已生成 {len(res['dowels'])} 个独立销钉对象")
        props.status = "\n".join(lines)
        self.report({"INFO"}, f"加销钉完成：{len(res['positions'])} 根")
        return {"FINISHED"}


class DOWEL_OT_swap(bpy.types.Operator):
    bl_idname = "dowel.swap"
    bl_label = "交换 A / B"
    bl_description = "交换挖孔件与长销件（仅公母一体模式有区别）"
    bl_options = {"REGISTER"}

    def execute(self, context):
        sel = [o for o in context.selected_objects if o.type == "MESH"]
        if len(sel) != 2:
            return {"CANCELLED"}
        active = context.active_object
        other = sel[0] if sel[1] == active else sel[1]
        context.view_layer.objects.active = other
        return {"FINISHED"}


class DOWEL_OT_import(bpy.types.Operator):
    bl_idname = "dowel.import_model"
    bl_label = "导入模型"
    bl_description = "导入 FBX / STL / OBJ / GLB"
    bl_options = {"REGISTER", "UNDO"}

    filepath: bpy.props.StringProperty(subtype="FILE_PATH")
    filter_glob: bpy.props.StringProperty(
        default="*.fbx;*.stl;*.obj;*.glb;*.gltf", options={"HIDDEN"})

    def invoke(self, context, event):
        context.window_manager.fileselect_add(self)
        return {"RUNNING_MODAL"}

    def execute(self, context):
        p = self.filepath
        ext = p.lower().rsplit(".", 1)[-1]
        try:
            if ext == "fbx":
                bpy.ops.import_scene.fbx(filepath=p)
            elif ext == "stl":
                bpy.ops.wm.stl_import(filepath=p)
            elif ext == "obj":
                bpy.ops.wm.obj_import(filepath=p)
            elif ext in ("glb", "gltf"):
                bpy.ops.import_scene.gltf(filepath=p)
            else:
                self.report({"ERROR"}, "不支持的文件类型")
                return {"CANCELLED"}
        except Exception as e:
            self.report({"ERROR"}, f"导入失败：{e}")
            return {"CANCELLED"}
        context.scene.dowel.status = f"已导入：{p}\n现在 Shift 点选两个要连接的零件。"
        return {"FINISHED"}


class DOWEL_OT_backup(bpy.types.Operator):
    bl_idname = "dowel.restore_backup"
    bl_label = "恢复原件"
    bl_description = "把 Dowel_Backup 里的备份网格复制回原位置"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        col = bpy.data.collections.get("Dowel_Backup")
        if not col or not col.objects:
            self.report({"ERROR"}, "没有备份")
            return {"CANCELLED"}
        for cp in list(col.objects):
            name = cp.get("src_name", cp.name.replace("_backup", ""))
            src = bpy.data.objects.get(name)
            if src is None:
                continue
            src.data = cp.data.copy()
            src.data.calc_loop_triangles()
        context.scene.dowel.status = f"已恢复 {len(col.objects)} 个原件网格"
        return {"FINISHED"}


class DOWEL_OT_export_fbx(bpy.types.Operator):
    bl_idname = "dowel.export_fbx"
    bl_label = "导出 FBX"
    bl_description = "把结果导出为 FBX（保留零件分层，单位按 1 单位 = 1 mm）"
    bl_options = {"REGISTER"}

    filepath: bpy.props.StringProperty(subtype="FILE_PATH")
    filter_glob: bpy.props.StringProperty(default="*.fbx", options={"HIDDEN"})

    def invoke(self, context, event):
        props = context.scene.dowel
        if not self.filepath:
            if props.last_file:
                stem = os.path.splitext(os.path.basename(props.last_file))[0]
                folder = os.path.dirname(props.last_file)
            else:
                stem = "dowel_result"
                folder = os.path.join(os.path.expanduser("~"), "Downloads")
            if not os.path.isdir(folder):
                folder = os.path.join(os.path.expanduser("~"), "Downloads")
            self.filepath = os.path.join(folder, stem + "_with_dowels.fbx")
        context.window_manager.fileselect_add(self)
        return {"RUNNING_MODAL"}

    def execute(self, context):
        props = context.scene.dowel
        scope = props.export_scope
        try:
            bpy.ops.export_scene.fbx(
                filepath=self.filepath,
                use_selection=(scope == "SELECTED"),
                use_visible=(scope == "VISIBLE"),
                object_types={"MESH"},
                use_mesh_modifiers=True,
                mesh_smooth_type="FACE",
                bake_anim=False,
                add_leaf_bones=False,
                path_mode="AUTO",
                apply_scale_options="FBX_SCALE_NONE",
                global_scale=1.0,
                axis_forward="-Z",
                axis_up="Y",
            )
        except Exception as e:
            self.report({"ERROR"}, f"导出失败：{e}")
            return {"CANCELLED"}
        props.status = "✓ 已导出 FBX\n" + self.filepath + "\n单位：1 单位 = 1 mm（导入时按毫米选择）"
        self.report({"INFO"}, "FBX 已导出")
        return {"FINISHED"}


# ====================================================================== 面板
class DOWEL_PT_panel(bpy.types.Panel):
    bl_label = "一键加销钉"
    bl_idname = "DOWEL_PT_panel"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "销钉"

    def draw(self, context):
        layout = self.layout
        props = context.scene.dowel

        box = layout.box()
        box.label(text="① 选中要连接的两个零件", icon="RESTRICT_SELECT_OFF")
        sel = [o for o in context.selected_objects if o.type == "MESH"]
        if len(sel) == 2:
            active = context.active_object
            B = active if active in sel else sel[1]
            A = sel[1] if sel[0] == active else sel[0]
            box.label(text=f"A（挖孔）: {A.name}", icon="MESH_DATA")
            box.label(text=f"B（配合）: {B.name}", icon="MESH_DATA")
            box.operator("dowel.swap", icon="ARROW_LEFTRIGHT")
        else:
            box.label(text=f"已选 {len(sel)} 个（需要 2 个）", icon="INFO")

        col = layout.column(align=True)
        col.label(text="② 参数", icon="SETTINGS")
        col.prop(props, "d")
        col.prop(props, "l")
        col.prop(props, "clear")
        col.prop(props, "count")
        col.prop(props, "mode", text="")
        col.prop(props, "keep")
        col.prop(props, "do_decimate")

        row = layout.row(align=True)
        row.scale_y = 1.3
        row.operator("dowel.check", icon="VIEWZOOM")
        row = layout.row()
        row.scale_y = 2.0
        row.operator("dowel.add", icon="MOD_BOOLEAN")

        if props.status:
            box = layout.box()
            box.label(text="③ 结果", icon="CHECKMARK")
            for line in props.status.split("\n"):
                box.label(text=line)

        box = layout.box()
        box.label(text="④ 导出", icon="EXPORT")
        box.prop(props, "export_scope", text="")
        row = box.row()
        row.scale_y = 1.4
        row.operator("dowel.export_fbx", icon="FILE_3D")

        layout.separator()
        layout.operator("dowel.import_model", icon="IMPORT")
        layout.operator("dowel.restore_backup", icon="FILE_REFRESH")


# ====================================================================== 注册
classes = (
    DowelProps,
    DOWEL_OT_check,
    DOWEL_OT_add,
    DOWEL_OT_swap,
    DOWEL_OT_import,
    DOWEL_OT_backup,
    DOWEL_OT_export_fbx,
    DOWEL_PT_panel,
)


def register():
    for c in classes:
        bpy.utils.register_class(c)
    bpy.types.Scene.dowel = bpy.props.PointerProperty(type=DowelProps)


def unregister():
    del bpy.types.Scene.dowel
    for c in reversed(classes):
        bpy.utils.unregister_class(c)


if __name__ == "__main__":
    register()
