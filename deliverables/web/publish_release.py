"""创建 v1.3.1 Release、上传三个 zip、下载回校验 SHA-256。"""
import json, urllib.request, urllib.error, hashlib, os, subprocess

TOKEN = ''
p = subprocess.run(['git', 'credential', 'fill'], input='protocol=https\nhost=github.com\n',
                   capture_output=True, text=True)
for line in p.stdout.splitlines():
    if line.startswith('password='):
        TOKEN = line.split('=', 1)[1]
if not TOKEN:
    raise SystemExit('no token')

REPO = 'tjh01a/dowel-studio'
TAG = 'v1.3.1'
API = 'https://api.github.com/repos/' + REPO
HDR = {
    'Authorization': 'Bearer ' + TOKEN,
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'dowel-studio-release',
}

def req(url, method='GET', data=None, headers=None):
    h = dict(HDR)
    if headers:
        h.update(headers)
    body = json.dumps(data).encode() if data is not None else None
    r = urllib.request.Request(url, data=body, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=120) as resp:
            return json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        print('HTTP', e.code, e.read().decode()[:500])
        raise

body = """## 销钉工坊 v1.3.1

浏览器里给 3D 打印模型加**销钉（定位销 + 盲孔）**，并支持**整件切割**与**彩色 3MF 保色导出**。纯前端，模型不上传。

### 本版：大模型卡顿热修（基于 v1.3.0）

**问题**：199.9 万面模型进入整件切割后几乎不可用。200 万面实测单次预览 2.8 s，且进入切割和每次拖动手柄都会同步触发。

**修复**：60 万面以上自动关闭布尔预览、改为手动按钮；Manifold 按几何缓存（200 万面缓存后 2.9 s→1.4 s）；两块归组走快路径跳过全模型布尔（72 万面 9.4 s→6.4 s）。实测 72 万面进入切割 **13 ms**、12 次拖动 **7 ms**。

### v1.3.0 回顾：整件切割与圈选全面重写

**根因修复**
v1.2.1 的整件切割用**无限平面** `splitByPlane`，界面上的切面大小只是示意、几何上从未使用 —— 圈一个关节，平面照样把躯干、另一条手臂、腿全部切开。v1.3.0 换成**有限切刀**：只在设定半径内下刀，圈外材料一点不动。半径拉到最大时与旧版数学等价（有回归断言保证）。

**圈选定面**
- 圈心用最小包围圆 + 射线落点（落空用最近点兜底）；
- 圈内 61 点采样做 PCA：细长肢体 → **横切**（法线垂直于走向），团块 → **平行屏幕**；
- 用切面处的**真实截面轮廓**反推圆心与半径，修正"采样只落在朝向相机的半边"造成的偏移（实测圆心偏 3.3 mm → 修正到手臂轴线上）；
- 朝向可手动切换：横切肢体 / 平行屏幕 / 竖直 / 水平 / 贴合该面。

**确认前可预览**
红色 = 将被锯掉的材料，橙色线框笼 = 这一刀的作用范围，黄色线 = 切面与模型的实际交线；状态行写出「切成几件 / A 侧体积 / B 侧体积」。没切断时明确提示「只开了一道槽」，给「加大范围 / 保留为开槽 / 取消」三个按钮。

**新控件**
局部切刀 / 整件两半一键切换、作用半径、锯缝厚度、圆盘/方片、贴合当前部位、覆盖整件、撤销上一次切割。

### 实测

带关节的 T 形件：圈手臂 → 自动判横切，法线 `(0.998, -0.04, 0.056)` ≈ X；切后「躯干+头+手臂根」22.31 cm³ /「手臂末段」0.71 cm³，**躯干体积完全不变**；接口自动检测到 72 个接触点、面积 79 mm²、0 互嵌，可直接加销钉。

### 下载

| 文件 | 用途 |
|---|---|
| `DowelStudio_v1.3.1_portable.zip` | **便携版**：解压后双击 `启动网页工具.bat`（需要 Python 3） |
| `DowelStudio_v1.3.1_web.zip` | 静态站点：丢到任意静态服务器 / GitHub Pages |
| `DowelStudio_v1.3.1_source.zip` | 源码 + 计划书 + 开发日志 + 全部测试 |

> 纯网页工具，没有 `.exe` 安装程序；便携版就是"解压即用"的完整发行包。

### 校验和（SHA-256）
```
c7d83240b4d9f01d2fa6293d73c498e38b2a91e078b6a4a0f02aa44acfe38bdc  DowelStudio_v1.3.1_portable.zip
d3e3880b5696c9fa3a68533349a993bbbf08cfe55a118459391fac67ba7d375f  DowelStudio_v1.3.1_web.zip
723ac392531845c78b2353cda809da3665eb3723df8d046a60583e412916f32e  DowelStudio_v1.3.1_source.zip
```

### 测试

467 项断言全部通过：几何 231 + 局部切割 92 + E2E 57 + 圈选语义 26 + 局部切割 E2E 49 + 大模型性能 12。20 万面模型单次预览 336 ms / 切割 330 ms。

### 已知限制
- 布尔后新面按最近面继承颜色，接缝处可能出现 1–2 个面跳色（用户已确认先记录不修，切片软件里重涂即可）；
- 孔口边缘厚度未单独校验，斜面/极薄壁理论上可能穿底；
- 平面切割窗口小于互嵌区时会留下残余互嵌；
- 套筒类接口的 PCA 法线可能退化；
- 250 万面全量导出峰值内存约 1 GB，建议只导出「修改的零件」。

完整说明见仓库 [README](https://github.com/tjh01a/dowel-studio#readme)，逐版踩坑见 [docs/DEVLOG.md](https://github.com/tjh01a/dowel-studio/blob/main/docs/DEVLOG.md)。
"""

rel = req(API + '/releases', 'POST', {
    'tag_name': TAG, 'name': 'Dowel Studio v1.3.1 — 大模型卡顿热修（局部切刀 / 圈选重写）',
    'body': body, 'draft': False, 'prerelease': False,
})
print('release id', rel['id'], rel['html_url'])

upload_url = rel['upload_url'].split('{')[0]
for name in ['DowelStudio_v1.3.1_portable.zip', 'DowelStudio_v1.3.1_web.zip', 'DowelStudio_v1.3.1_source.zip']:
    p = 'release/' + name
    data = open(p, 'rb').read()
    h = hashlib.sha256(data).hexdigest()
    r = urllib.request.Request(upload_url + '?name=' + name, data=data, method='POST', headers={
        'Authorization': 'Bearer ' + TOKEN,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/zip',
        'Content-Length': str(len(data)),
        'User-Agent': 'dowel-studio-release',
    })
    with urllib.request.urlopen(r, timeout=180) as resp:
        j = json.loads(resp.read().decode())
    # 下载回校验
    rr = urllib.request.Request(j['browser_download_url'], headers={'User-Agent': 'dowel-studio-release'})
    with urllib.request.urlopen(rr, timeout=180) as resp:
        back = hashlib.sha256(resp.read()).hexdigest()
    print(name, 'uploaded', j['size'], 'sha256', h, 'download match', h == back)
    if h != back:
        raise SystemExit('SHA mismatch for ' + name)

# 更新仓库描述与 topics
req(API, 'PATCH', {
    'description': '销钉工坊：浏览器里给 3D 打印模型加销钉；v1.3 局部切刀只切圈定范围，切前可见锯缝预览，彩色 3MF 保色导出',
    'topics': ['3d-printing', 'dowel', 'threejs', 'manifold-3d', '3mf', 'bambu-studio', 'orcaslicer', 'webgl', 'no-backend', 'cutting'],
})
print('repo metadata updated')
