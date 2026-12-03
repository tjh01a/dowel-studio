import bpy, json, sys, os
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
FBX = argv[0]
OUT = argv[1]

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=FBX)

scene = bpy.context.scene
objs = [o for o in scene.objects if o.type == "MESH"]

items = []
total_v = total_t = 0
for o in objs:
    me = o.data
    me.calc_loop_triangles()
    tris = len(me.loop_triangles)
    total_v += len(me.vertices)
    total_t += tris
    bb = [o.matrix_world @ Vector(c) for c in o.bound_box]
    mn = [min(p[i] for p in bb) for i in range(3)]
    mx = [max(p[i] for p in bb) for i in range(3)]
    items.append({
        "name": o.name,
        "verts": len(me.vertices),
        "tris": tris,
        "loc": [round(v, 4) for v in o.location],
        "scale": [round(v, 4) for v in o.scale],
        "dim": [round(mx[i] - mn[i], 3) for i in range(3)],
        "min": [round(v, 3) for v in mn],
        "max": [round(v, 3) for v in mx],
        "parent": o.parent.name if o.parent else None,
        "materials": [m.name for m in me.materials if m],
    })

# global bbox
allmin = [min(i["min"][k] for i in items) for k in range(3)]
allmax = [max(i["max"][k] for i in items) for k in range(3)]

res = {
    "unit_system": scene.unit_settings.system,
    "scale_length": scene.unit_settings.scale_length,
    "object_count": len(items),
    "total_verts": total_v,
    "total_tris": total_t,
    "global_min": allmin,
    "global_max": allmax,
    "objects": items,
}
with open(OUT, "w", encoding="utf-8") as f:
    json.dump(res, f, ensure_ascii=False, indent=1)
print("WROTE", OUT, "objects", len(items), "tris", total_t)
