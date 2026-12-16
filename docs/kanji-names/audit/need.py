"""Чтения без сцены: need.py [ранг слова=4000]. Главное чтение знака считается нужным всегда."""
import json,re,sys
from pathlib import Path
sys.stdout.reconfigure(encoding='utf8')
A=Path(__file__).resolve().parent.parent/'work/kanji-app3'
rd=lambda f:json.loads((A/f).read_text(encoding='utf8'))
n,s,e,K=[rd(f) for f in('names.json','stories.json','examples.json','kanji.json')]
H=lambda t:''.join(chr(ord(c)-96) if 'ァ'<=c<='ヶ' else c for c in t)
full=lambda t:H(t).replace('.','').replace('-','')
base=lambda t:re.sub(r'[.\-].*$','',H(t).lstrip('-'))
J=sorted(s['kanji'],key=lambda c:K[c].get('f') or 9999)
def groups(c):
    g={}
    for w,wr,f,r,kd,cn in e[c]:
        x=g.setdefault((kd,cn),dict(rank=f or 99999,w=w,wr=wr,forms=set()));x['forms'].add(r)
    return g
def home(g,r):
    for (kd,cn),x in g.items():
        if kd=='on' and (cn==r or r in x['forms']):return kd,cn
    for kd,cn in g:
        if kd=='kun' and full(cn)==H(r):return kd,cn
    for (kd,cn),x in g.items():
        if kd=='kun' and (base(cn)==r or r in x['forms']):return kd,cn
def need(c,lim):
    g=groups(c);x=s['kanji'][c];have={home(g,y['r']) for y in [x,*x.get('more',[])]}-{None};out=[]
    for i,((kd,cn),y) in enumerate(g.items()):
        if i and y['rank']>lim:continue
        if (kd,cn) in have:continue
        b=base(cn)
        if kd=='kun' and (len(b)>1 and b in {base(q) for k2,q in have if k2=='kun'}):continue
        out.append((kd,full(cn),y['w'],y['wr'],y['rank']))
        have.add((kd,cn))
    return out
if __name__=='__main__':
    lim=int(sys.argv[1]) if len(sys.argv)>1 else 4000
    R=[(c,q) for c in J for q in need(c,lim)]
    print(len(R),'кун',sum(q[0]=='kun' for _,q in R),'знаков',len({c for c,_ in R}))
    if '-l' in sys.argv:
        for i,c in enumerate(J,1):
            q=[y for y in need(c,lim)]
            if q:print(i,c,n['kanji'][c]['keyword'],'|',' · '.join(f"{y[1]} {y[2]}{'='+y[3] if y[0]=='on' else ''} {y[4]}" for y in q))
