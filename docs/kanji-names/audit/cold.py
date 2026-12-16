"""Тест «холодного читателя»: make <папка> [знаки] — партии с пропуском; score <папка> — сверка догадок."""
import json,re,sys,random
from pathlib import Path
from collections import Counter,defaultdict
sys.stdout.reconfigure(encoding='utf8')
D=Path(__file__).resolve().parent;A=D.parent/'work/kanji-app3'
sys.path.insert(0,str(D))
rd=lambda p:json.loads(Path(p).read_text(encoding='utf8'))
wr=lambda p,x:Path(p).write_text(json.dumps(x,ensure_ascii=False,indent=0),encoding='utf8')
def plain(t):return re.sub(r'\[\[([^]]+)\]\]|\{\{([^}]+)\}\}|<<([^>]+)>>',lambda m:next(i for i in m.groups() if i).split('|')[-1],t or '')
def norm(t):return re.sub(r'[^а-я ]','',t.casefold().replace('ё','е')).strip()
END=re.compile(r'(ироваться|ывать|ивать|аться|яться|иться|еться|ться|ать|ять|ить|еть|уть|ти|ость|ение|ание|ный|ной|ний|ая|яя|ое|ее|ый|ий|ой|ка|ок|а|я|о|е|ы|и|ь)$')
def stem(w):
    r=END.sub('',w);return r if len(r)>=3 else w
def same(a,b):
    a,b=norm(a),norm(b)
    if a==b:return True
    x,y=[stem(w) for w in a.split()],[stem(w) for w in b.split()]
    return bool(x) and x==y
def main():
    mode,out=sys.argv[1],D/'cold'/sys.argv[2];out.mkdir(parents=True,exist_ok=True)
    n=rd(A/'names.json')['kanji'];K=rd(A/'kanji.json')
    if mode=='make':
        import composition;composition.APP=A
        from composition import calculate_rows
        rows,_=calculate_rows(0,99999);P={r['kanji']:r for r in rows};s=rd(A/'stories.json')['kanji']
        J=sorted(s,key=lambda c:K[c].get('f') or 9999)
        T=[c for c in J if len(sys.argv)<4 or c in sys.argv[3]]
        random.seed(1);random.shuffle(T);size=180;key={}
        for b in range(0,len(T),size):
            rowsb=[]
            for i,c in enumerate(T[b:b+size],b+1):
                key[i]=c
                rowsb.append(dict(id=i,parts=[p['name'] for p in P[c]['parts']] if P[c]['showsFormula'] else [],story=plain(re.sub(r'\{\{[^}]+\}\}','___',s[c]['meaning']))))
            wr(out/f'in-{b//size+1:02}.json',rowsb)
        wr(out/'key.json',key);print(len(T),'карточек,',-(-len(T)//size),'партий')
    else:
        key=rd(out/'key.json');J=sorted(n,key=lambda c:K[c].get('f') or 9999);rank={c:i+1 for i,c in enumerate(J)}
        res={};manual=rd(out/'manual.json') if (out/'manual.json').exists() else {}
        for p in sorted(out.glob('out-*.json')):
            for x in rd(p):
                c=key[str(x['id'])];k=n[c]['keyword'];g=x['g'];alts=[k,*n[c].get('alt',[]),*n[c].get('synonyms',[])]
                v='точно' if g and same(g[0],k) else 'среди трёх' if any(same(a,b) for a in g for b in alts) else 'не совпало'
                res[c]=dict(verdict=manual.get(c,v) if v=='не совпало' else v,key=k,guess=g,conf=x['conf'],rank=rank[c])
        wr(out/'result.json',res);print('ответов',len(res),'из',len(key))
        for a,b in((1,100),(101,500),(501,9999),(1,9999)):
            C=Counter(x['verdict'] for x in res.values() if a<=x['rank']<=b);t=sum(C.values()) or 1
            print(a,b,t,{q:f'{w} ({w/t:.0%})' for q,w in C.most_common()})
main()
