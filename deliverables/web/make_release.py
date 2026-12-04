import zipfile, hashlib, os
V = 'v1.3.1'
web = 'deliverables/web'

def zf(path, files):
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for src, dst in files:
            z.write(src, dst)

pref = 'DowelStudio_' + V
zf('release/DowelStudio_' + V + '_portable.zip', [
    (web + '/dist/bundle.js', pref + '/dist/bundle.js'),
    (web + '/dist/index.html', pref + '/dist/index.html'),
    (web + '/dist/manifold.wasm', pref + '/dist/manifold.wasm'),
    (web + '/dist/style.css', pref + '/dist/style.css'),
    (web + '/serve.py', pref + '/serve.py'),
    (web + '/启动网页工具.bat', pref + '/启动网页工具.bat'),
    (web + '/README_网页版.md', pref + '/README_网页版.md'),
])
zf('release/DowelStudio_' + V + '_web.zip', [
    (web + '/dist/bundle.js', 'DowelStudio_' + V + '_web/bundle.js'),
    (web + '/dist/index.html', 'DowelStudio_' + V + '_web/index.html'),
    (web + '/dist/manifold.wasm', 'DowelStudio_' + V + '_web/manifold.wasm'),
    (web + '/dist/style.css', 'DowelStudio_' + V + '_web/style.css'),
])
srcfiles = []
names = [
    'src/export3mf.js', 'src/geom.js', 'src/loaders.js', 'src/main.js', 'src/threemf.js',
    'index.html', 'style.css', 'build.mjs', 'package.json', 'package-lock.json', 'serve.py',
    '启动网页工具.bat', 'README_网页版.md',
    '计划书_彩色3MF与单体切割.md', '计划书_v1.2_自动预览_切割高亮_3MF兼容.md',
    '计划书_v1.3_整件切割与圈选重写.md',
    'test_split_local.mjs', 'test_split_local_ui.mjs', 'test_lasso.mjs',
    'make_joint_stl.mjs', 'shot_joint.mjs', 'testdata/joint_T.stl',
    'make_big_stl.mjs', 'test_big_perf.mjs', 'bench_preview.mjs',
]
for f in names:
    p = os.path.join(web, f)
    if os.path.exists(p):
        srcfiles.append((p, 'DowelStudio_' + V + '_source/' + f))
srcfiles.append(('README.md', 'DowelStudio_' + V + '_source/README.md'))
srcfiles.append(('docs/DEVLOG.md', 'DowelStudio_' + V + '_source/docs/DEVLOG.md'))
zf('release/DowelStudio_' + V + '_source.zip', srcfiles)

for n in ['DowelStudio_' + V + '_portable.zip', 'DowelStudio_' + V + '_web.zip', 'DowelStudio_' + V + '_source.zip']:
    p = 'release/' + n
    h = hashlib.sha256(open(p, 'rb').read()).hexdigest()
    print(h + '  ' + n + '  ' + str(os.path.getsize(p)) + ' bytes')
