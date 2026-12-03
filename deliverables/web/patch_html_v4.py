import io

p = 'index.html'
s = io.open(p, encoding='utf-8').read()

# 尺寸默认值：销 2.0 / 间隙 0.2
s = s.replace('<input type="number" id="size" value="2.5" min="0.8" max="30" step="0.1" />',
              '<input type="number" id="size" value="2.0" min="0.8" max="30" step="0.1" />')
s = s.replace('<input type="number" id="sizeTol" value="0.20" min="0" max="1" step="0.01" class="tol" />',
              '<input type="number" id="sizeTol" value="0.20" min="0" max="1" step="0.01" class="tol" />')

# 标签更明确
s = s.replace('<label>深度 <em>mm</em></label>', '<label>单侧深度 <em>mm</em></label>')
s = s.replace('<label>大小 <em>mm</em></label>', '<label>销钉直径 <em>mm</em></label>')
s = s.replace('<span class="unit">公差</span>\n        </div>\n      </div>\n\n      <div class="field">\n        <label>大小 <em>mm</em></label>',
              '<span class="unit">深度公差</span>\n        </div>\n      </div>\n\n      <div class="field">\n        <label>销钉直径 <em>mm</em></label>')
s = s.replace('<input type="number" id="sizeTol" value="0.20" min="0" max="1" step="0.01" class="tol" />\n          <span class="unit">公差</span>',
              '<input type="number" id="sizeTol" value="0.20" min="0" max="1" step="0.01" class="tol" />\n          <span class="unit">配合间隙</span>')

# 实时配合读数
s = s.replace('''      <div class="field two">
        <div>
          <label>数量</label>''', '''      <div id="fitNote" class="fit-note"></div>

      <div class="field two">
        <div>
          <label>数量</label>''')

# 几何中心 → 只看 A+B
s = s.replace('''        <div class="check-wrap">
          <label class="check"><input type="checkbox" id="centered" /> 几何中心</label>
        </div>''', '''        <div class="check-wrap">
          <label class="check"><input type="checkbox" id="isolateBox" /> 只看 A+B</label>
        </div>''')

# 提示文案
s = s.replace('<div class="note" id="paramNote">孔径 = 大小 + 大小公差；孔深 = 深度 + 深度公差。</div>',
              '<div class="note" id="paramNote">销钉 Ø2.0 + 间隙 0.2 → 两件各开 Ø2.2 盲孔，另生成独立销钉。</div>')

# 视图工具
s = s.replace('''    <div id="viewTools" class="view-tools hidden">
      <button id="btnExplode">分离查看</button>
      <button id="btnXray">透视</button>
    </div>''', '''    <div id="viewTools" class="view-tools hidden">
      <button id="btnExplode">分离查看</button>
      <button id="btnXray">透视</button>
      <button id="btnSection">剖面</button>
      <button id="btnIsolate">只看 A+B</button>
    </div>''')

# bundle 版本
s = s.replace('bundle.js?v=031', 'bundle.js?v=040')
io.open(p, 'w', encoding='utf-8').write(s)

# ---------- style ----------
p = 'style.css'
s = io.open(p, encoding='utf-8').read()
s = s.replace('''.note {''', '''.fit-note {
  margin: 2px 0 10px;
  padding: 7px 9px;
  border-radius: 7px;
  background: #0e1a26;
  border: 1px solid #22384d;
  font-size: 10.5px;
  line-height: 1.55;
  color: #8fa6bd;
}
.fit-note b { color: #e8eef5; font-weight: 600; }

.note {''')
io.open(p, 'w', encoding='utf-8').write(s)
print('html + css patched')
