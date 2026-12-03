"""
dowel_tool.py — 在已拆件模型的两件之间自动生成销钉/销孔。

用法（Blender 无头模式）：
  blender -b --python dowel_tool.py -- \
      --fbx model.fbx --pairs "part_11:part_2" \
      --d 2.5 --L 5 --clear 0.15 --count 2 --mode dowel \
      --out ./out

参数：
  --pairs   A:B[,C:D]   A 为要挖孔的件，B 为另一件；法线由 A 指向 B
  --d       销钉公称直径 mm
  --L       单侧有效深度 mm
  --clear   单边间隙 mm
  --count   每对销钉数量
  --mode    dowel（两孔+独立销）| peg（A 挖孔，B 长销）
  --decimate 每个零件的目标三角面数（0 表示不处理）
"""
import bpy, bmesh, sys, os, json, math, random
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

# ------------------------------------------------------------------ args
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
args = {}
i = 0
while i < len(argv):
    if argv[i].startswith("--"):
        key = argv[i][2:]
        val = argv[i + 1] if i + 1 < len(argv) and not argv[i + 1].startswith("--") else "1"
        args[key] = val
        i += 2
    else:
        i += 1

FBX = args["fbx"]
OUT = args["out"]
PAIRS = [p.split(":") for p in args.get("pairs", "").split(",") if ":" in p]
D = float(args.get("d", 2.5))
L = float(args.get("L", 5.0))
CLEAR = float(args.get("clear", 0.15))
COUNT = int(args.get("count", 2))
MODE = args.get("mode", "dowel")
DECIMATE = int(args.get("decimate", 0))
OVERLAP = 0.50          # 孔越过接口的量
WALL = 0.8              # 孔壁到外表面的最小安全距离
os.makedirs(OUT, exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=FBX)
scene = bpy.context.scene
meshes = {o.name: o for o in scene.objects if o.type == "MESH"}


def log(*a):
    print("[dowel]", *a, flush=True)


def decimate(o, target):
    n = len(o.data.polygons)
    if target and n > target:
        m = o.modifiers.new("dec", "DECIMATE")
        m.ratio = target / n
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier=m.name)
        log(f"decimate {o.name}: {n} -> {len(o.data.polygons)}")


def bake_transform(o):
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    if o.parent:
        bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def world_geo(o):
    M = o.matrix_world
    vs = [M @ v.co for v in o.data.vertices]
    polys = [tuple(p.vertices) for p in o.data.polygons]
    return vs, polys


def make_bvh(o):
    vs, polys = world_geo(o)
    return BVHTree.FromPolygons(vs, polys, all_triangles=False), vs


def sample_verts(vs, n=4000):
    step = max(1, len(vs) // n)
    return vs[::step]


def contact_points(a, b, tol=0.8, n=4000):
    bvh_b, _ = make_bvh(b)
    pts, ds = [], []
    for v in sample_verts(world_geo(a)[0], n):
        hit = bvh_b.find_nearest(v, tol * 2)
        if hit and hit[3] is not None and hit[3] < tol:
            pts.append(np.array([v.x, v.y, v.z]))
            ds.append(hit[3])
    return np.array(pts) if pts else np.zeros((0, 3)), ds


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
        return (a[0]-o[0])*(b[1]-o[1]) - (a[1]-o[1])*(b[0]-o[0])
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
        x1, y1 = h[i]; x2, y2 = h[(i+1) % len(h)]
        s += x1*y2 - x2*y1
    return abs(s) * 0.5


def inside_poly(p, h):
    if len(h) < 3:
        return False
    x, y = p
    inside = False
    j = len(h) - 1
    for i in range(len(h)):
        xi, yi = h[i]; xj, yj = h[j]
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
        x1, y1 = h[i]; x2, y2 = h[(i+1) % len(h)]
        dx, dy = x2 - x1, y2 - y1
        t = max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy + 1e-12)))
        px, py = x1 + t * dx, y1 + t * dy
        best = min(best, math.hypot(x - px, y - py))
    return best


def is_inside(bvh, pt):
    """奇偶法判断点是否在闭合网格内部。"""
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


def bottom_exists(bvh, p, n, depth, sign):
    return is_inside(bvh, p + n * (sign * depth))


def bottom_wall(bvh, p, n, depth, sign):
    """孔底到下一层外表面的剩余壁厚。"""
    origin = p + n * (sign * (depth + 0.02))
    hit = bvh.ray_cast(origin, n * sign, 2.0)
    return 99.0 if hit[0] is None else hit[3]


def lateral_ok(bvh, p, n, u, v, r, depth_mid, sign):
    """检查孔壁外侧是否有足够材料。sign=+1 表示孔沿 +n 深入。"""
    base = p + n * (sign * min(depth_mid, 1.0))
    for k in range(8):
        ang = k * math.pi / 4
        d = (u * math.cos(ang) + v * math.sin(ang)).normalized()
        hit = bvh.ray_cast(base + d * r, d, WALL + 0.4)
        if hit[0] is not None and hit[3] < WALL:
            return False
    return True


def add_cylinder(p, n, r, length, name, chamfer=0.0):
    """在 p 处、沿 n 方向生成长度 length 的圆柱（p 为圆柱中点）。"""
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


def export_stl(obj, path):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.wm.stl_export(filepath=path, export_selected_objects=True,
                          ascii_format=False, apply_modifiers=True)
    log("export", path)


def mesh_stats(o):
    me = o.data
    bm = bmesh.new()
    bm.from_mesh(me)
    open_edges = sum(1 for e in bm.edges if not e.is_manifold)
    bm.free()
    return {"name": o.name, "verts": len(me.vertices), "tris": len(me.loop_triangles),
            "non_manifold_edges": open_edges}


report = {"fbx": FBX, "params": {"d": D, "L": L, "clear": CLEAR, "count": COUNT,
                                 "mode": MODE, "overlap": OVERLAP}, "pairs": []}

for A_name, B_name in PAIRS:
    A, B = meshes[A_name], meshes[B_name]
    log(f"=== {A_name} -> {B_name} ===")
    for o in (A, B):
        decimate(o, DECIMATE or None)
        bake_transform(o)

    A.data.calc_loop_triangles(); B.data.calc_loop_triangles()
    pts, ds = contact_points(A, B)
    if len(pts) < 30:
        log("接触点不足，跳过", len(pts))
        continue
    c, n, u, v, rms, eig = fit_plane(pts)
    # 用质心方向校正法线：A -> B
    va, _ = world_geo(A); vb, _ = world_geo(B)
    ca = np.array([[p.x, p.y, p.z] for p in va]).mean(axis=0)
    cb = np.array([[p.x, p.y, p.z] for p in vb]).mean(axis=0)
    n = np.array(n)
    if np.dot(n, cb - ca) < 0:
        n = -n
    nv = Vector(n.tolist()).normalized()
    uv_pts = np.stack([(pts - c) @ u, (pts - c) @ v], axis=1)
    hull = hull2d(uv_pts)
    area = poly_area(hull)
    log(f"contact n={len(pts)} rms={rms:.3f} area={area:.1f} normal={tuple(round(x,2) for x in n)}")

    bvh_a, _ = make_bvh(A)
    bvh_b, _ = make_bvh(B)

    r = D / 2.0
    margin = r + 0.9
    cu, cv = Vector(u.tolist()), Vector(v.tolist())
    center2d = (0.0, 0.0)
    cands = []
    rej = {"edge": 0, "inside": 0, "wall": 0, "lateral": 0}
    # 在接触凸包内取网格候选点
    us = [p[0] for p in hull]; vs = [p[1] for p in hull]
    if not us:
        continue
    step = max(0.5, D * 0.3)
    for x in np.arange(min(us), max(us) + 1e-6, step):
        for y in np.arange(min(vs), max(vs) + 1e-6, step):
            if not inside_poly((x, y), hull):
                continue
            if dist_to_poly((x, y), hull) < margin:
                rej["edge"] += 1
                continue
            p = Vector(c.tolist()) + cu * float(x) + cv * float(y)
            if not bottom_exists(bvh_a, p, nv, L, -1) or not bottom_exists(bvh_b, p, nv, L, +1):
                rej["inside"] += 1
                continue
            if bottom_wall(bvh_a, p, nv, L, -1) < 1.0 or bottom_wall(bvh_b, p, nv, L, +1) < 1.0:
                rej["wall"] += 1
                continue
            dA = dB = L
            if not lateral_ok(bvh_a, p, nv, cu, cv, r, L * 0.5, -1):
                rej["lateral"] += 1
                continue
            if not lateral_ok(bvh_b, p, nv, cu, cv, r, L * 0.5, +1):
                rej["lateral"] += 1
                continue
            cands.append((p, dA, dB, dist_to_poly((x, y), hull)))

    log(f"valid candidates={len(cands)} reject={rej}")
    # 先取最靠中心的点，再最远点采样
    cands.sort(key=lambda t: -t[3])
    picked = []
    for cand in cands:
        if all((cand[0] - q[0]).length >= D * 1.8 for q in picked):
            picked.append(cand)
        if len(picked) >= COUNT:
            break
    if not picked and cands:
        picked = [cands[0]]
    if picked and len(picked) < COUNT:
        log("max spread from first =", round(max((c[0]-picked[0][0]).length for c in cands), 2))
    log(f"picked={len(picked)}")

    hole_r = r + CLEAR
    peg_objs = []
    for idx, (p, dA, dB, edge) in enumerate(picked):
        # A 的孔：从 p+n*overlap 到 p-n*L
        cA = p + nv * (OVERLAP - (L + OVERLAP) / 2)
        hole_a = add_cylinder(cA, nv, hole_r, L + OVERLAP, f"holeA_{idx}")
        boolean(A, hole_a)
        if MODE == "peg":
            # B 上长销：从 p-L 到 p+L-0.3，半径 r；B 不挖孔
            total = 2 * L - 0.3
            cp = p + nv * (total / 2 - L)
            peg = add_cylinder(cp, nv, r, total, f"peg_{idx}", chamfer=0.35)
            boolean(B, peg, "UNION")
        else:
            # B 的孔：从 p-overlap 到 p+L
            cB = p - nv * (OVERLAP - (L + OVERLAP) / 2)
            hole_b = add_cylinder(cB, nv, hole_r, L + OVERLAP, f"holeB_{idx}")
            boolean(B, hole_b)
            total = 2 * L - 0.4
            cp = p
            peg = add_cylinder(cp, nv, r, total, f"dowel_{idx}", chamfer=0.35)
            peg_objs.append(peg)
        log(f"peg {idx} at {tuple(round(x,2) for x in p)} dA={dA:.1f} dB={dB:.1f} edge={edge:.1f}")

    A.data.calc_loop_triangles(); B.data.calc_loop_triangles()
    pair_report = {
        "a": A_name, "b": B_name, "rms": round(rms, 3), "area": round(area, 1),
        "normal": [round(float(x), 3) for x in n],
        "center": [round(float(x), 2) for x in c],
        "pegs": [{"pos": [round(float(x), 2) for x in p],
                  "depth_a": round(dA, 1), "depth_b": round(dB, 1),
                  "edge_margin": round(edge, 1)} for p, dA, dB, edge in picked],
        "mesh_a": mesh_stats(A), "mesh_b": mesh_stats(B),
    }
    report["pairs"].append(pair_report)

    # export
    tag = f"{A_name}__{B_name}"
    export_stl(A, os.path.join(OUT, f"{A_name}_holes.stl"))
    export_stl(B, os.path.join(OUT, f"{B_name}_{'peg' if MODE=='peg' else 'holes'}.stl"))
    if MODE == "dowel":
        for i, peg in enumerate(peg_objs):
            export_stl(peg, os.path.join(OUT, f"dowel_{i+1}_d{D:g}_l{L:g}.stl"))

    # preview
    for o in meshes.values():
        o.hide_render = o not in (A, B)
    A.color = (0.85, 0.25, 0.20, 1)
    B.color = (0.20, 0.50, 0.85, 1)
    for peg in peg_objs:
        peg.color = (0.95, 0.75, 0.20, 1)
        peg.hide_render = False

    scene.render.engine = "BLENDER_WORKBENCH"
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "OBJECT"
    scene.display.shading.show_shadows = True
    scene.display.shading.show_cavity = True
    scene.display.shading.background_type = "VIEWPORT"
    scene.display.shading.background_color = (0.15, 0.16, 0.18)
    scene.render.resolution_x = 1100
    scene.render.resolution_y = 900
    cam_data = bpy.data.cameras.new("cam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 52
    cam = bpy.data.objects.new("cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    center = Vector(c.tolist())

    def shot(name, direction, target=None, scale=52):
        tgt = target or center
        cam.location = tgt + direction.normalized() * 160
        cam.rotation_euler = (tgt - cam.location).to_track_quat("-Z", "Y").to_euler()
        cam_data.ortho_scale = scale
        scene.render.filepath = os.path.join(OUT, f"{name}_{tag}.png")
        bpy.ops.render.render(write_still=True)

    front = Vector((0, -1, 0.05))
    shot("preview_front", front)
    # 爆炸：A 沿 -n 移开
    A.location = A.location - nv * 16
    shot("preview_explode", front, scale=62)
    A.location = A.location + nv * 16
    # 只看 A 的孔（从 +n 方向看）
    B.hide_render = True
    for peg in peg_objs:
        peg.hide_render = True
    shot("preview_A_holes", nv, scale=34)
    # 只看 B 的孔（从 -n 方向看）
    A.hide_render = True
    B.hide_render = False
    shot("preview_B_holes", -nv, scale=34)

json.dump(report, open(os.path.join(OUT, "report.json"), "w", encoding="utf-8"),
          ensure_ascii=False, indent=1)
log("DONE", OUT)
