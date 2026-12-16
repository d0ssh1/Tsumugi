"""Набор для тренировки: 40 знаков (12 частых, 18 средних, 10 редких) со словом, у которого есть перевод → work/kanji-app3/recall-cards.json"""
import json,random,re,sys
from pathlib import Path
sys.stdout.reconfigure(encoding='utf8')
D=Path(__file__).resolve().parent;sys.path.insert(0,str(D));A=D.parent/'work/kanji-app3'
import composition;composition.APP=A
from composition import calculate_rows
from need import groups,home,s,n,J
K=json.loads((A/"kanji.json").read_text("utf8"));PARTS={r["kanji"]:r["parts"] for r in calculate_rows(0,99999)[0]}
strokes=lambda v:[x for y in v["c"] for x in([y] if isinstance(y,str) else strokes(y))]
T=json.loads((A/'translations.json').read_text('utf8'));random.seed(16)
W,E=[json.loads((A/f).read_text('utf8')) for f in('words.json','examples.json')]
REAL={'寸':'мера длины, около 3 см','彳':'идти, дорога'} # настоящее значение понятнее ключа
def segs(w,c):
    """Слово по знакам: знак, его чтение, ключ кандзи. Окуригана без ключа."""
    e=W[w][1];assert len(e)==len(w),w
    return [[k,r,n['kanji'].get(k,{}).get('keyword','') if k in K else ''] for k,r in zip(w,e)]
WORD={'調':'調査'}  # слово, где видно главное значение, а не просто самое частое
APPROVED=set('日会国大十二中人出時社分月')
def card(c):
    g=groups(c);x=s['kanji'][c];h=home(g,x['r'])
    if c in APPROVED or not h or g[h]['w'] not in T or '[[' not in x['meaning'] or len(g[h]['w'])>3:return
    if c in WORD:
        y=next(y for y in E[c] if y[0]==WORD[c]);g[h]=dict(g[h],w=y[0],wr=y[1])
    return dict(c=c,key=n['kanji'][c]['keyword'],alt=n['kanji'][c].get('alt',[]),w=g[h]['w'],kana=g[h]['wr'],tr=T[g[h]['w']],story=x['meaning'],hint=x['reading'],r=x['r'],segs=segs(g[h]['w'],c),
        strokes=strokes(K[c]['v']),parts=[dict(id=p['id'],name=p['name'],s=[i-1 for i in p['strokes']]) for p in PARTS[c] if not p['loose']])
# Набор закреплён: выбран случайно (12 частых, 18 средних, 10 редких), прогресс хранится по этим знакам.
out=[card(c) for c in '敬記府調完病初在永百屋透湧押本渉次要督功畑暴眠唐衛憧得週捕六騎様法泣装特魔思化品']
(A/'recall-cards.json').write_text(json.dumps(out,ensure_ascii=False,indent=1),encoding='utf8')
print(len(out),' '.join(f"{x['c']}{x['w']}" for x in out))
# Части этих знаков: форма, объяснение, картинка. Набор знаков выше от этого не зависит.
IMG=json.loads(re.search(r'const IMAGES = (\{.*?\});',(A/'index.html').read_text('utf8'))[1])
OFF={'忄'}  # на картинке свеча от прежнего имени, к «пульсу» не подходит
parts={};MAP=json.loads((D/'read/partmap.json').read_text('utf8'))  # свежий состав: node audit/consistency.mjs
for x in out:
    for p in x['parts']:
        i=p['id'];q=parts.setdefault(i,dict(id=i,name=p['name'],story=s['components'][i]['story'],in_=[]));q['in_'].append(x['c'])
        if 'strokes' in q:continue
        m=MAP[i];own=len(m['strokes'])==len(p['s'])
        q['strokes']=m['strokes'] if own else [x['strokes'][j] for j in p['s']]
        q['parts']=m['parts'] if own else []
        k=n['kanji'].get(i,{});real=REAL.get(i) or k.get('keyword') or n['parts'].get(i,{}).get('meaning') or n['parts'].get(i,{}).get('formNote')
        if real!=q['name']:q['real']=real or ''
        if i in IMG and i not in OFF:q['img']=IMG[i]
for q in parts.values():q['in']=q.pop('in_')
# Вложенные части: только справка по нажатию, в заучивание и счёт не входят.
def ref(i):
    k=n['kanji'].get(i,{});p=n['parts'].get(i,{});m=MAP.get(i);c=s['components'].get(i)
    name=p.get('name') or k.get('part') or k.get('keyword')
    q=dict(id=i,name=name,story=c['story'] if c else s['kanji'][i]['meaning'],strokes=m['strokes'] if m else strokes(K[i]['v']),parts=m['parts'] if m else [],inner=True)
    real=REAL.get(i) or k.get('keyword') or p.get('meaning') or p.get('formNote')
    if real and real!=name:q['real']=real
    if not m:q['parts']=[dict(id=y['id'],name=y['name'],s=[j-1 for j in y['strokes']]) for y in PARTS.get(i,[]) if not y['loose']]
    return q
todo=[y['id'] for q in parts.values() for y in q['parts'] if y['id']]
while todo:
    i=todo.pop()
    if i not in parts:parts[i]=ref(i);todo+=[y['id'] for y in parts[i]['parts'] if y['id'] and y['id']!=i]
print('вложенных справок',sum('inner' in q for q in parts.values()),[(i,q['name'],q['story'][:60]) for i,q in parts.items() if 'inner' in q and i not in s['components']])
(A/'recall-parts.json').write_text(json.dumps(parts,ensure_ascii=False,indent=1),encoding='utf8')
print('частей',len(parts),'с картинкой',sum('img' in q for q in parts.values()),'подчасти:',[(i,[y['name'] for y in q['parts']]) for i,q in parts.items() if q['parts']])
