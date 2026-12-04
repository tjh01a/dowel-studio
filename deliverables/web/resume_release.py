"""续传 v1.3.1 Release 缺失的资产并逐个下载回校验 SHA-256。"""
import json, urllib.request, urllib.error, hashlib, subprocess

p = subprocess.run(['git', 'credential', 'fill'], input='protocol=https\nhost=github.com\n',
                   capture_output=True, text=True)
TOKEN = [l.split('=', 1)[1] for l in p.stdout.splitlines() if l.startswith('password=')][0]
API = 'https://api.github.com/repos/tjh01a/dowel-studio'
HDR = {'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/vnd.github+json',
       'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'dowel-studio-release'}

def req(url, method='GET', data=None, headers=None, raw=False):
    h = dict(HDR)
    if headers: h.update(headers)
    body = json.dumps(data).encode() if data is not None else None
    r = urllib.request.Request(url, data=body, method=method, headers=h)
    with urllib.request.urlopen(r, timeout=300) as resp:
        b = resp.read()
        return b if raw else json.loads(b.decode())

rel = req(API + '/releases/tags/v1.3.1')
print('release', rel['id'], rel['html_url'])
have = {a['name']: a for a in rel['assets']}
upload_url = rel['upload_url'].split('{')[0]
names = ['DowelStudio_v1.3.1_portable.zip', 'DowelStudio_v1.3.1_web.zip', 'DowelStudio_v1.3.1_source.zip']
for name in names:
    if name not in have:
        data = open('release/' + name, 'rb').read()
        r = urllib.request.Request(upload_url + '?name=' + name, data=data, method='POST', headers={
            'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/vnd.github+json',
            'Content-Type': 'application/zip', 'Content-Length': str(len(data)),
            'User-Agent': 'dowel-studio-release',
        })
        with urllib.request.urlopen(r, timeout=300) as resp:
            have[name] = json.loads(resp.read().decode())
        print('uploaded', name)
    local = hashlib.sha256(open('release/' + name, 'rb').read()).hexdigest()
    for attempt in range(3):
        try:
            back = hashlib.sha256(req(have[name]['url'], headers={'Accept': 'application/octet-stream'}, raw=True)).hexdigest()
            break
        except Exception as e:
            print('  retry download', attempt + 1, str(e)[:80])
            back = ''
    print(name, 'size', have[name]['size'], 'sha match', local == back)
    if local != back:
        raise SystemExit('SHA mismatch ' + name)

repo = req(API)
want = '销钉工坊：浏览器里给 3D 打印模型加销钉；v1.3 局部切刀只切圈定范围，切前可见锯缝预览，彩色 3MF 保色导出'
if repo['description'] != want:
    req(API, 'PATCH', {'description': want})
    print('description updated')
print('done')
