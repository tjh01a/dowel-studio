import bpy, sys, os, glob
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
SRC, OUT = argv[0], argv[1]

bpy.ops.wm.read_factory_settings(use_empty=True)
for f in sorted(glob.glob(os.path.join(SRC, "*.stl"))):
    bpy.ops.wm.stl_import(filepath=f)
    o = bpy.context.object
    o.name = os.path.splitext(os.path.basename(f))[0]

scene = bpy.context.scene
objs = {o.name: o for o in scene.objects if o.type == "MESH"}

for name, o in objs.items():
    if name.startswith("part_11"):
        o.color = (0.85, 0.25, 0.20, 1)
    elif name.startswith("part_2"):
        o.color = (0.20, 0.50, 0.85, 1)
    elif name.startswith("dowel"):
        o.color = (0.95, 0.75, 0.20, 1)
    else:
        o.color = (0.72, 0.73, 0.75, 1)

# bounds
mn = Vector((1e9,) * 3); mx = Vector((-1e9,) * 3)
for o in objs.values():
    for c in o.bound_box:
        p = o.matrix_world @ Vector(c)
        for k in range(3):
            mn[k] = min(mn[k], p[k]); mx[k] = max(mx[k], p[k])
center = (mn + mx) / 2
size = (mx - mn).length

scene.render.engine = "BLENDER_WORKBENCH"
scene.display.shading.light = "STUDIO"
scene.display.shading.color_type = "OBJECT"
scene.display.shading.show_shadows = True
scene.display.shading.show_cavity = True
scene.display.shading.cavity_type = "BOTH"
scene.display.shading.background_type = "VIEWPORT"
scene.display.shading.background_color = (0.16, 0.17, 0.19)
scene.render.resolution_x = 1100
scene.render.resolution_y = 1400

cam_data = bpy.data.cameras.new("cam")
cam_data.type = "ORTHO"
cam = bpy.data.objects.new("cam", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam

def shot(name, target, direction, scale, res=(1100, 1400)):
    scene.render.resolution_x, scene.render.resolution_y = res
    cam_data.ortho_scale = scale
    cam.location = target + direction.normalized() * (size + 100)
    cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
    scene.render.filepath = os.path.join(OUT, name)
    bpy.ops.render.render(write_still=True)

front = Vector((0.08, -1, 0.03))
shot("final_full.png", center, front, size * 1.12, (900, 1400))

shoulder = Vector((155.6, 139.0, 104.0))
for d in objs.values():
    if d.name.startswith("dowel"):
        d.hide_render = True
shot("final_shoulder.png", shoulder, front, 46, (1100, 950))

# exploded close-up
arm = objs["part_11_holes"]
arm.location = arm.location - Vector((1, 0.09, -0.045)).normalized() * 16
for d in objs.values():
    if d.name.startswith("dowel"):
        d.hide_render = False
shot("final_shoulder_explode.png", shoulder, front, 62, (1100, 950))
print("done")
