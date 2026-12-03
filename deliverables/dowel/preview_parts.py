import bpy, sys, os, math
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
FBX, OUTDIR = argv[0], argv[1]

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=FBX)
scene = bpy.context.scene

meshes = [o for o in scene.objects if o.type == "MESH"]

palette = [
    (0.85, 0.20, 0.20), (0.20, 0.55, 0.85), (0.95, 0.65, 0.15), (0.30, 0.75, 0.45),
    (0.65, 0.35, 0.80), (0.90, 0.45, 0.70), (0.25, 0.75, 0.80), (0.55, 0.55, 0.25),
    (0.80, 0.40, 0.15), (0.40, 0.40, 0.90), (0.20, 0.80, 0.60), (0.75, 0.25, 0.45),
    (0.45, 0.65, 0.25), (0.90, 0.75, 0.40), (0.50, 0.50, 0.50),
]

for i, o in enumerate(sorted(meshes, key=lambda x: x.name)):
    o.color = (*palette[i % len(palette)], 1.0)
    # decimate for preview
    if len(o.data.polygons) > 40000:
        m = o.modifiers.new("dec", "DECIMATE")
        m.ratio = 40000.0 / len(o.data.polygons)
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier=m.name)

# bounds
mn = Vector((1e9, 1e9, 1e9)); mx = Vector((-1e9, -1e9, -1e9))
for o in meshes:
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
scene.render.resolution_x = 1000
scene.render.resolution_y = 1000
scene.render.film_transparent = False

cam_data = bpy.data.cameras.new("cam")
cam = bpy.data.objects.new("cam", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam
cam_data.lens = 60

def look_at(obj, target):
    d = target - obj.location
    obj.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()

views = {
    "front": Vector((0, -1, 0.08)),
    "side": Vector((1, -0.15, 0.08)),
    "three_quarter": Vector((0.8, -0.9, 0.35)),
}
for name, direction in views.items():
    cam.location = center + direction.normalized() * size * 1.05
    look_at(cam, center)
    scene.render.filepath = os.path.join(OUTDIR, f"preview_{name}.png")
    bpy.ops.render.render(write_still=True)
    print("rendered", name)
