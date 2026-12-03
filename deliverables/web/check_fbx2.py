import bpy, sys, os
from mathutils import Vector
folder = sys.argv[sys.argv.index("--") + 1]
for name in ["zY", "zX", "znX", "znY"]:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=os.path.join(folder, name + ".fbx"))
    for o in [x for x in bpy.context.scene.objects if x.type == "MESH"]:
        bb = [o.matrix_world @ Vector(c) for c in o.bound_box]
        mn = [round(min(p[i] for p in bb), 2) for i in range(3)]
        mx = [round(max(p[i] for p in bb), 2) for i in range(3)]
        print(name, "bbox", mn, mx, "size", [round(mx[i]-mn[i],2) for i in range(3)])
