import bpy, sys, os, json, math, random
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
FBX, OUT = argv[0], argv[1]

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=FBX)
scene = bpy.context.scene
dg = bpy.context.evaluated_depsgraph_get()

meshes = sorted([o for o in scene.objects if o.type == "MESH"], key=lambda o: o.name)

def decimate(o, target=25000):
    n = len(o.data.polygons)
    if n > target:
        m = o.modifiers.new("dec", "DECIMATE")
        m.ratio = target / n
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier=m.name)

def world_data(o):
    me = o.data
    M = o.matrix_world
    vs = [M @ v.co for v in me.vertices]
    polys = [tuple(p.vertices) for p in me.polygons]
    return vs, polys

info = {}
for o in meshes:
    decimate(o)
    vs, _ = world_data(o)
    arr = np.array([[v.x, v.y, v.z] for v in vs])
    info[o.name] = {
        "centroid": arr.mean(axis=0).tolist(),
        "min": arr.min(axis=0).tolist(),
        "max": arr.max(axis=0).tolist(),
        "verts": len(vs),
    }

cache = {}
def get_bvh(name):
    if name not in cache:
        o = bpy.data.objects[name]
        vs, polys = world_data(o)
        cache[name] = BVHTree.FromPolygons(vs, polys, all_triangles=False)
    return cache[name]

def bbox_overlap(a, b, pad=0.6):
    for k in range(3):
        if info[a]["max"][k] + pad < info[b]["min"][k] or info[b]["max"][k] + pad < info[a]["min"][k]:
            return False
    return True

def hull_area(pts):
    pts = sorted(set((round(p[0], 4), round(p[1], 4)) for p in pts))
    if len(pts) < 3:
        return 0.0
    def cross(o, a, b):
        return (a[0]-o[0])*(b[1]-o[1]) - (a[1]-o[1])*(b[0]-o[0])
    lower = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    hull = lower[:-1] + upper[:-1]
    if len(hull) < 3:
        return 0.0
    s = 0.0
    for i in range(len(hull)):
        x1, y1 = hull[i]; x2, y2 = hull[(i+1) % len(hull)]
        s += x1*y2 - x2*y1
    return abs(s) * 0.5

random.seed(0)
results = []
names = [o.name for o in meshes]
for i in range(len(names)):
    for j in range(i+1, len(names)):
        a, b = names[i], names[j]
        if not bbox_overlap(a, b):
            continue
        va, _ = world_data(bpy.data.objects[a])
        bvh = get_bvh(b)
        step = max(1, len(va)//2500)
        pts = []
        dists = []
        for v in va[::step]:
            hit = bvh.find_nearest(v)
            if hit and hit[3] is not None and hit[3] < 0.8:
                pts.append((v.x, v.y, v.z))
                dists.append(hit[3])
        if len(pts) < 30:
            continue
        P = np.array(pts)
        c = P.mean(axis=0)
        cov = np.cov((P-c).T)
        w, vec = np.linalg.eigh(cov)
        normal = vec[:, 0]
        resid = (P-c) @ normal
        rms = float(np.sqrt((resid**2).mean()))
        # 2d hull
        e1 = vec[:, 2]; e2 = vec[:, 1]
        uv = np.stack([(P-c) @ e1, (P-c) @ e2], axis=1)
        area = hull_area(uv.tolist())
        results.append({
            "a": a, "b": b, "n": len(pts),
            "rms": round(rms, 3),
            "area": round(area, 2),
            "mean_dist": round(float(np.mean(dists)), 3),
            "center": [round(x, 2) for x in c.tolist()],
            "normal": [round(float(x), 3) for x in normal.tolist()],
            "eig": [round(float(x), 2) for x in w.tolist()],
        })

results.sort(key=lambda r: (-r["n"], r["rms"]))
json.dump({"objects": info, "pairs": results}, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("WROTE", OUT, "pairs", len(results))
for r in results[:12]:
    print(f'{r["a"]:>8s} - {r["b"]:<8s} n={r["n"]:4d} rms={r["rms"]:.2f} area={r["area"]:.0f} center={r["center"]}')
