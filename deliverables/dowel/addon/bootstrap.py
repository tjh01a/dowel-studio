import bpy
import sys
import os

BASE = os.path.dirname(os.path.abspath(__file__))
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
if argv:
    bpy.ops.wm.read_factory_settings(use_empty=True)
if BASE not in sys.path:
    sys.path.insert(0, BASE)

try:
    if hasattr(bpy.types.Scene, "dowel"):
        print("[dowel] already registered")
    else:
        import dowel_addon
        dowel_addon.register()
        print("[dowel] addon registered")
except Exception as e:
    print("[dowel] register failed:", e)

if argv:
    path = argv[0]
    ext = path.lower().rsplit(".", 1)[-1]
    try:
        if ext == "fbx":
            bpy.ops.import_scene.fbx(filepath=path)
        elif ext == "stl":
            bpy.ops.wm.stl_import(filepath=path)
        elif ext == "obj":
            bpy.ops.wm.obj_import(filepath=path)
        elif ext in ("glb", "gltf"):
            bpy.ops.import_scene.gltf(filepath=path)
        print("[dowel] imported", path)
        if hasattr(bpy.context.scene, "dowel"):
            bpy.context.scene.dowel.last_file = path
            bpy.context.scene.dowel.status = (
                "模型已导入。\nShift 点选两个要连接的零件，然后点“一键加销钉”。")
    except Exception as e:
        print("[dowel] import failed:", e)
