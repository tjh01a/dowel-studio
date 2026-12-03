import bpy, sys, os
argv = sys.argv[sys.argv.index("--") + 1:]
FBX, OUT = argv[0], argv[1]
names = argv[2].split(",")
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=FBX)
for name in names:
    o = bpy.data.objects.get(name)
    if not o:
        print("MISSING", name); continue
    bpy.ops.object.select_all(action='DESELECT')
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.wm.stl_export(filepath=os.path.join(OUT, name + ".stl"),
                          export_selected_objects=True, ascii_format=False)
    print("exported", name, len(o.data.polygons))
