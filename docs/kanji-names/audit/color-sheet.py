"""Лист раскрашенных форм для проверки глазами: color-sheet.py <выход.html> (страница ?n=0,1,2…)"""
import json,sys
from pathlib import Path
A=Path(__file__).resolve().parent;P=A.parent/'work/kanji-app3'
M=json.loads((A/'read/partmap.json').read_text('utf8'));H=json.loads((P/'names.json').read_text('utf8'))['shapeParts']
C=['#1a9e8a','#e8730c','#7b4be0','#d6246e'];o=''
for i,ps in H.items():
    col={k:C[j] for j,p in enumerate(ps) for k in p['s']}
    o+=f'<div><svg>'+''.join(f'<path d="{d}" stroke="{col.get(k,"#f00")}"/>' for k,d in enumerate(M[i]['strokes'],1))+'</svg><p>'+' '.join(f'<b style="color:{C[j]}">{p["name"]}</b>' for j,p in enumerate(ps))+'</p></div>'
Path(sys.argv[1]).write_text('<meta charset=utf8><style>body{margin:0;background:#fff;display:grid;grid-template-columns:repeat(8,1fr);font:12px/1.15 sans-serif}div{text-align:center;height:132px}svg{width:92px;height:92px;fill:none;stroke-width:5}p{margin:0}</style>'+o+"<script>const n=+new URLSearchParams(location.search).get('n');[...document.querySelectorAll('div')].forEach((d,i)=>{if(Math.floor(i/24)!==n)d.remove()});document.querySelectorAll('svg').forEach(v=>{const b=v.getBBox(),n=Math.max(b.width,b.height)*1.15;v.setAttribute('viewBox',`${b.x+b.width/2-n/2} ${b.y+b.height/2-n/2} ${n} ${n}`)})</script>",'utf8')
