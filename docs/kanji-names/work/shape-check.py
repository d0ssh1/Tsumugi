import json,fitz
from pathlib import Path
read=lambda p: json.loads(Path(p).read_text(encoding="utf-8"))
db=read('kanji-app2/kanji.json')
def children(n):
 for v in n['c']:
  if isinstance(v,dict):
   yield v
   yield from children(v)
def strokes(n):
 for v in n['c']:
  if isinstance(v,str):yield v
  else:yield from strokes(v)
nodes={c:d['v'] for c,d in db.items() if 'v' in d}
for c,d in sorted(db.items(),key=lambda x:x[1].get('f') or 99999):
 if 'v' in d:
  for v in children(d['v']):
   for k in ('u','e'):
    if v.get(k):nodes.setdefault(v[k],v)
ls=[x for f in 'abc' for x in read('../audit/names-'+f+'.json')]
for i in range(3):
 s='<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800">'
 for j,x in enumerate(ls[i*100:i*100+100]):
  n=nodes.get(x['c'])
  if not n:print('no',x['c']);continue
  s+=f'<g transform="translate({80*(j%10)},{80*(j//10)}) scale(0.7)" fill="none" stroke="'+('#1747bf' if x['decision']=='review' else '#292929')+'" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">'+''.join(f'<path d="{d}"/>' for d in strokes(n))+'</g>'
 doc=fitz.open(stream=(s+'</svg>').encode(),filetype='svg')
 doc[0].get_pixmap().save(f'shapes{i}.png')
