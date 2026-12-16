"""Ищет в историях следы прежних имён частей (все names.json из backup/)."""
import json,re,glob,sys
from collections import defaultdict
from pathlib import Path
sys.stdout.reconfigure(encoding='utf8')
D=Path(__file__).resolve().parent;A=D.parent/'work/kanji-app3';sys.path.insert(0,str(D))
from composition import calculate_rows
rd=lambda p:json.loads(Path(p).read_text(encoding='utf8'))
s,n=rd(A/'stories.json')['kanji'],rd(A/'names.json')
pl=lambda t:re.sub(r'\[\[([^]]+)\]\]|\{\{([^}]+)\}\}|<<([^>]+)>>',lambda m:next(i for i in m.groups() if i).split('|')[-1],t or '')
def nm(d):
    r={c:k.get('part') or k.get('keyword') for c,k in d.get('kanji',{}).items() if isinstance(k,dict)}
    r.update({c:(k.get('name') if isinstance(k,dict) else k) for c,k in d.get('parts',{}).items()});return r
cur=nm(n);old=defaultdict(set)
for f in glob.glob(str(D.parent/'backup/**/names.json'),recursive=True):
    for c,v in nm(rd(f)).items():
        if v and cur.get(c) and v!=cur[c]:old[c].add(v)
rows,_=calculate_rows(0,99999)
for r in rows:
    c=r['kanji'];x=s[c];T=[('знач',x['meaning']),(x['r'],x['reading']),*((m['r'],m['reading']) for m in x.get('more',[]))]
    for g in {p['id'] for p in r['parts']}:
        for o in old.get(g,()):
            w=o.split()[-1].lower();st=w[:max(4,len(w)-2)]
            if len(w)<4 or st[:4] in cur[g].lower():continue
            for k,t in T:
                if t and re.search(r'\b'+re.escape(st),re.sub(r'\{\{.*?\}\}','',pl(re.sub(r'\[\[[^]]+\]\]','',t))).lower()):print(c,g,o,'→',cur[g],'|',k,t)
