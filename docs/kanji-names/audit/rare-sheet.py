"""Лист форм редких частей для глаз: rare-sheet.html в scratch (не в рабочей копии)"""
import sys
from pathlib import Path
import importlib
r=importlib.import_module('rare-parts')
out=''.join(f"<div><svg viewBox='0 0 109 109'>{''.join(f'<path d=\"{d}\"/>' for d in r.M[i]['strokes'])}</svg>{nm}</div>" for i,nm,*_ in r.rows())
Path(sys.argv[1]).write_text("<meta charset=utf8><style>body{margin:6px;font:13px sans-serif;display:grid;grid-template-columns:repeat(12,100px)}svg{width:80px;height:80px;fill:none;stroke:#000;stroke-width:4;display:block}div{height:108px}</style>"+out+"<script>document.querySelectorAll('svg').forEach(v=>{const b=v.getBBox(),n=Math.max(b.width,b.height)*1.15;v.setAttribute('viewBox',`${b.x+b.width/2-n/2} ${b.y+b.height/2-n/2} ${n} ${n}`)})</script>",encoding='utf8')
