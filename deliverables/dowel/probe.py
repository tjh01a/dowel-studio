import bpy, sys, math
from mathutils import Vector
from mathutils.bvhtree import BVHTree

FBX = sys.argv[sys.argv.index("--") + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=FBX)
o = bpy.data.objects["part_11"]
if len(o.data.polygons) > 120000:
    m = o.modifiers.new("d", "DECIMATE"); m.ratio = 120000 / len(o.data.polygons)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier=m.name)

M = o.matrix_world
vs = [M @ v.co for v in o.data.vertices]
polys = [tuple(p.vertices) for p in o.data.polygons]
bvh = BVHTree.FromPolygons(vs, polys, all_triangles=False)

n = Vector((0.995, 0.094, -0.045)).normalized()
for p in [Vector((155.84, 137.85, 106.78)), Vector((155.61, 137.73, 101.48)), Vector((155.7, 137.8, 104.1))]:
    print("=== point", tuple(round(x, 2) for x in p))
    origin = p + n * 1.0
    d = -n
    total = 0.0
    for k in range(6):
        hit = bvh.ray_cast(origin, d, 40)
        if hit[0] is None:
            print("  no more hits after", round(total, 2))
            break
        print("  hit", k, "at dist", round(total + hit[3], 2), "point", tuple(round(x, 2) for x in hit[0]))
        total += hit[3]
        origin = hit[0] + d * 0.02
        total += 0.02
