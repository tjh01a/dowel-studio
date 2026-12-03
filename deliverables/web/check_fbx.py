import bpy, sys, os
from mathutils import Vector
argv = sys.argv[sys.argv.index("--") + 1:]
folder = argv[0]
for name in ["threejs", "blender", "zup1", "zup100", "unreal"]:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    path = os.path.join(folder, name + ".fbx")
    try:
        bpy.ops.import_scene.fbx(filepath=path)
    except Exception as e:
        print(name, "IMPORT FAIL", e); continue
    objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    print(name, "meshes", len(objs), [o.name for o in objs])
    for o in objs:
        bb = [o.matrix_world @ Vector(c) for c in o.bound_box]
        mn = [round(min(p[i] for p in bb), 2) for i in range(3)]
        mx = [round(max(p[i] for p in bb), 2) for i in range(3)]
        print("   bbox", mn, mx, "size", [round(mx[i]-mn[i],2) for i in range(3)])
