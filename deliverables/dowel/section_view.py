import bpy, sys, os, math
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
SRC, OUT = argv[0], argv[1]
import glob, json
rep = json.load(open(os.path.join(SRC, "report.json"), encoding="utf-8"))
pegs = rep["pairs"][0]["pegs"]
CENTER = Vector((sum(p["pos"][0] for p in pegs)/len(pegs),
                 sum(p["pos"][1] for p in pegs)/len(pegs),
                 sum(p["pos"][2] for p in pegs)/len(pegs)))
Y = CENTER.y

bpy.ops.wm.read_factory_settings(use_empty=True)

files = {
    "A": rep["pairs"][0]["a"] + "_holes.stl",
    "B": rep["pairs"][0]["b"] + "_holes.stl",
}
for i, f in enumerate(sorted(glob.glob(os.path.join(SRC, "dowel_*.stl")))):
    files[f"D{i+1}"] = os.path.basename(f)
colors = {"A": (0.85, 0.25, 0.20, 1), "B": (0.20, 0.50, 0.85, 1),
          "D1": (0.95, 0.75, 0.20, 1), "D2": (0.95, 0.75, 0.20, 1)}
objs = []
for k, f in files.items():
    path = os.path.join(SRC, f)
    if not os.path.exists(path):
        continue
    bpy.ops.wm.stl_import(filepath=path)
    o = bpy.context.object
    o.name = k
    o.color = colors[k]
    objs.append(o)

# slab
bpy.ops.mesh.primitive_cube_add(size=1, location=(CENTER.x, Y, CENTER.z))
slab = bpy.context.object
slab.scale = (70, 0.3, 70)
bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
slab.hide_render = True

for o in objs:
    m = o.modifiers.new("sec", "BOOLEAN")
    m.operation = "INTERSECT"
    m.solver = "EXACT"
    m.object = slab
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier=m.name)

bpy.data.objects.remove(slab, do_unlink=True)

scene = bpy.context.scene
scene.render.engine = "BLENDER_WORKBENCH"
scene.display.shading.light = "STUDIO"
scene.display.shading.color_type = "OBJECT"
scene.display.shading.show_shadows = False
scene.display.shading.show_cavity = True
scene.display.shading.cavity_type = "BOTH"
scene.display.shading.background_type = "VIEWPORT"
scene.display.shading.background_color = (0.16, 0.17, 0.19)
scene.render.resolution_x = 1400
scene.render.resolution_y = 900

cam_data = bpy.data.cameras.new("cam")
cam_data.type = "ORTHO"
cam_data.ortho_scale = 40
cam = bpy.data.objects.new("cam", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam
cam.location = CENTER + Vector((0, -100, 0))
cam.rotation_euler = (CENTER - cam.location).to_track_quat("-Z", "Y").to_euler()
scene.render.filepath = os.path.join(OUT, "section_pegs.png")
bpy.ops.render.render(write_still=True)

cam_data.ortho_scale = 22
cam.location = CENTER + Vector((25, -80, 18))
cam.rotation_euler = (CENTER - cam.location).to_track_quat("-Z", "Y").to_euler()
scene.render.filepath = os.path.join(OUT, "section_pegs_close.png")
bpy.ops.render.render(write_still=True)
print("section done")
