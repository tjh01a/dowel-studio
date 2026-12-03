import bpy
import sys
import os

BASE = os.path.dirname(os.path.abspath(__file__))
FBX = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else ""
OUT = sys.argv[sys.argv.index("--") + 2] if "--" in sys.argv else BASE

bpy.ops.wm.read_factory_settings(use_empty=True)

sys.path.insert(0, BASE)
import dowel_addon
dowel_addon.register()

bpy.ops.import_scene.fbx(filepath=FBX)

A = bpy.data.objects["part_11"]
B = bpy.data.objects["part_2"]
bpy.ops.object.select_all(action="DESELECT")
A.select_set(True)
B.select_set(True)
bpy.context.view_layer.objects.active = B

p = bpy.context.scene.dowel
p.d = 2.2
p.l = 4.0
p.clear = 0.15
p.count = 2
p.mode = "DOWEL"
p.keep = True
p.do_decimate = 0

res = bpy.ops.dowel.add()
print("OPERATOR_RESULT", res)
print("STATUS_START")
print(p.status)
print("STATUS_END")

# export for inspection
os.makedirs(OUT, exist_ok=True)
for name in ("part_11", "part_2"):
    o = bpy.data.objects[name]
    o.data.calc_loop_triangles()
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.wm.stl_export(filepath=os.path.join(OUT, name + "_addon.stl"),
                          export_selected_objects=True, ascii_format=False)
for o in bpy.data.objects:
    if o.name.startswith("dowel_"):
        bpy.ops.object.select_all(action="DESELECT")
        o.select_set(True)
        bpy.context.view_layer.objects.active = o
        bpy.ops.wm.stl_export(filepath=os.path.join(OUT, o.name + ".stl"),
                              export_selected_objects=True, ascii_format=False)

p.export_scope = "VISIBLE"
print("EXPORT", bpy.ops.dowel.export_fbx(filepath=os.path.join(OUT, "result.fbx")))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, "addon_test.blend"))
print("SAVED", OUT)
