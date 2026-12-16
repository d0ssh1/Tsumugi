"""Составные части, которые прямо входят не больше чем в 2 знака: имя, состав, история, где стоят. → список и листы-картинки (SVG)"""
import json,sys,collections
from pathlib import Path
sys.stdout.reconfigure(encoding='utf8')
import composition
A=Path(__file__).resolve().parent.parent/'work/kanji-app3';composition.APP=A
from composition import calculate_rows
J=lambda f:json.loads((A/f).read_text('utf8'))
N,S,K=J('names.json'),J('stories.json'),J('kanji.json')
R={r['kanji']:[p for p in r['parts'] if not p['loose']] for r in calculate_rows(0,99999)[0]}
M=json.loads((Path(__file__).parent/'read/partmap.json').read_text('utf8'))
use=collections.defaultdict(dict)
for k in R:
    for p in R[k]:use[p['id']][k]=1
def rows():
    for i in list(use):
        if i in M and M[i]['parts'] and len(use[i])<=2:
            n=N['kanji'].get(i,{})
            yield i,next(p['name'] for k in use[i] for p in R[k] if p['id']==i),n.get('keyword'),K.get(i,{}).get('f') if i in R else None,[p['name'] for p in M[i]['parts']],S['components'][i]['story'],[(k,N['kanji'][k]['keyword'],S['kanji'][k]['meaning']) for k in use[i]]
if __name__=='__main__':
    for i,nm,kw,f,ps,st,u in rows():
        print(f"{i} {nm} | кандзи: {kw} f{f} | {'+'.join(ps)} ({','.join(str(len(use.get(q["id"],{}))) for q in M[i]['parts'])}) | {st}")
        for k,a,m in u:print(f"     {k} {a}: {m}")
