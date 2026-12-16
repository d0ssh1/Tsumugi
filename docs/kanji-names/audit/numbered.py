"""Лист с номерами линий: numbered.py <выход.html> <знаки через пробел>"""
import json,re,sys
from pathlib import Path
D=Path(__file__).resolve().parent
M=json.loads((D/'read/partmap.json').read_text('utf8'));o=''
for k,c in enumerate(sys.argv[2:],1):
    g=''
    for i,d in enumerate(M[c]['strokes']):
        x,y=map(float,re.match(r'M\s*([\d.]+)[, ]([\d.]+)',d).groups());g+=f'<path d="{d}"/><text x="{x}" y="{y}">{i+1}</text>'
    o+=f'<div><b>{k}</b><svg>{g}</svg></div>'
Path(sys.argv[1]).write_text('<meta charset=utf8><style>body{margin:0;background:#fff;display:grid;grid-template-columns:repeat(8,150px)}div{position:relative;height:150px}b{position:absolute;color:blue}svg{width:145px;height:145px;fill:none;stroke:#999;stroke-width:3}text{fill:red;stroke:none;font-weight:bold}</style>'+o+"<script>document.querySelectorAll('svg').forEach(v=>{const b=v.getBBox(),n=Math.max(b.width,b.height)*1.15;v.setAttribute('viewBox',`${b.x+b.width/2-n/2} ${b.y+b.height/2-n/2} ${n} ${n}`);v.querySelectorAll('text').forEach(t=>{t.style.fontSize=n/10+'px';t.setAttribute('x',t.getAttribute('x')-n/40)})})</script>",'utf8')
