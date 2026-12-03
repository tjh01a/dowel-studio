import bpy, sys, os, shutil, json
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
FBX, OUT, SRC = argv[0], argv[1], argv[2]
TARGET = int(argv[3]) if len(argv) > 3 else 50000
SKIP = {"part_11", "part_2"}

os.makedirs(OUT, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=FBX)
scene = bpy.context.scene

stats = []
for o in [x for x in scene.objects if x.type == "MESH"]:
    if o.name in SKIP:
        continue
    n = len(o.data.polygons)
    if n > TARGET:
        m = o.modifiers.new("dec", "DECIMATE")
        m.ratio = TARGET / n
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier=m.name)
    o.data.calc_loop_triangles()
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    path = os.path.join(OUT, f"{o.name}.stl")
    bpy.ops.wm.stl_export(filepath=path, export_selected_objects=True,
                          ascii_format=False, apply_modifiers=True)
    stats.append({"name": o.name, "tris": len(o.data.loop_triangles), "file": os.path.basename(path)})
    print("export", o.name, len(o.data.loop_triangles))

for f in ["part_11_holes.stl", "part_2_holes.stl"] + [x for x in os.listdir(SRC) if x.startswith("dowel_")]:
    s = os.path.join(SRC, f)
    if os.path.exists(s):
        shutil.copy2(s, os.path.join(OUT, f))

json.dump(stats, open(os.path.join(OUT, "parts.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("TOTAL", sum(s["tris"] for s in stats))
