import bpy, sys, os, math
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
FBX, OUTDIR = argv[0], argv[1]
PAIR = ("part_11", "part_2")
CENTER = Vector((155.66, 138.64, 103.69))
NORMAL = Vector((0.994, 0.094, -0.047)).normalized()

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=FBX)
scene = bpy.context.scene

meshes = {o.name: o for o in scene.objects if o.type == "MESH"}

for name, o in meshes.items():
    if len(o.data.polygons) > 60000:
        m = o.modifiers.new("dec", "DECIMATE")
        m.ratio = 60000.0 / len(o.data.polygons)
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier=m.name)

# colors
for name, o in meshes.items():
    if name == PAIR[0]:
        o.color = (0.90, 0.25, 0.20, 1)
    elif name == PAIR[1]:
        o.color = (0.20, 0.50, 0.85, 1)
    else:
        o.color = (0.55, 0.55, 0.55, 1)
        o.hide_render = True

# plane disk
bpy.ops.mesh.primitive_circle_add(vertices=48, radius=14, fill_type="NGON", location=CENTER)
disk = bpy.context.object
disk.rotation_mode = "QUATERNION"
disk.rotation_quaternion = NORMAL.to_track_quat("Z", "Y")
mat = bpy.data.materials.new("plane")
mat.diffuse_color = (1.0, 0.85, 0.2, 1)
disk.data.materials.append(mat)
disk.color = (1.0, 0.85, 0.2, 1)

scene.render.engine = "BLENDER_WORKBENCH"
scene.display.shading.light = "STUDIO"
scene.display.shading.color_type = "OBJECT"
scene.display.shading.show_shadows = True
scene.display.shading.show_cavity = True
scene.display.shading.background_type = "VIEWPORT"
scene.display.shading.background_color = (0.15, 0.16, 0.18)
scene.render.resolution_x = 1100
scene.render.resolution_y = 900
scene.render.film_transparent = False

cam_data = bpy.data.cameras.new("cam")
cam_data.type = "ORTHO"
cam_data.ortho_scale = 42
cam = bpy.data.objects.new("cam", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam

def look_at(obj, target):
    d = target - obj.location
    obj.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()

views = {
    "shoulder_side": NORMAL.copy(),
    "shoulder_front": Vector((0.25, -1, 0.05)),
    "shoulder_top": Vector((0.25, -0.1, 1)),
}
for name, direction in views.items():
    cam.location = CENTER + direction.normalized() * 120
    look_at(cam, CENTER)
    scene.render.filepath = os.path.join(OUTDIR, f"{name}.png")
    bpy.ops.render.render(write_still=True)
    print("rendered", name)

# exploded view
arm = meshes[PAIR[0]]
arm.location.x -= 22
disk.hide_render = True
for name, direction in {"explode_side": NORMAL.copy(), "explode_front": Vector((0.25, -1, 0.05))}.items():
    cam.location = CENTER + direction.normalized() * 120
    look_at(cam, CENTER)
    scene.render.filepath = os.path.join(OUTDIR, f"{name}.png")
    bpy.ops.render.render(write_still=True)
    print("rendered", name)
