import bpy, sys
from mathutils import Vector
path = sys.argv[sys.argv.index("--") + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=path)
objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
print("COUNT", len(objs))
for o in sorted(objs, key=lambda x: x.name):
    bb = [o.matrix_world @ Vector(c) for c in o.bound_box]
    mn = [round(min(p[i] for p in bb), 1) for i in range(3)]
    mx = [round(max(p[i] for p in bb), 1) for i in range(3)]
    print(o.name, "min", mn, "max", mx, "loc", [round(v,1) for v in o.location])
