from pathlib import Path as P
import re,json,shutil
A=P('kanji-app2');G=P('gloss/r500');B=P('../backup/parts-2026-12-14/second')
def load(p):
 b=B/p
 if not b.exists():
  b.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(p,b)
 return json.loads(b.read_text(encoding='utf8'))
def save(p,v):
 p.write_text(json.dumps(v,ensure_ascii=False,indent=1 if p.parent==G else None,separators=(',',':') if p.name=='names.json' else None),encoding='utf8')
N=load(A/'names.json');S=load(A/'stories.json')
inputs=[load(G/f'in-{i}.json') for i in '12']
outs=[load(G/f'out-{i}.json') for i in '12']
u,v=P('round2.txt').read_text(encoding='utf8').strip().split('\n---\n')
C={};names={};M={}
for line in u.splitlines():
 c,t,s=line.split('|',2);C[c]=s;names[c]=t
 if c in N['kanji']:N['kanji'][c]['part']=t
 if c in N['parts']:N['parts'][c].update(name=t,why=re.sub(r'\[\[(?:[^]|]+\|)?([^]]+)\]\]',r'\1',s))
for line in v.splitlines():
 c=line[0];m,r=re.split(r'\|(?=[^\[\]{}]*(?:<<|$))',line[2:],maxsplit=1)
 M[c]=(m,r)
C.update({'丸':'С кончика [[клюшка|клюшки]] скатилась [[капля]] и замёрзла прямо в воздухе. Получился ледяной [[шарик]].',
'三':'Видишь три полоски на груди моряка? Это его любимая [[тельняшка]].',
'二':'Видишь две поперечины железной дороги? Это [[шпалы]].',
'彳':'Видишь, как [[путник]] идёт под скатом крыши? Улица такая узкая, что крыша почти касается его головы. Это [[переулок]].',
'寸':'На конце длинной трубки загнулся носик. С него свисает одна липкая капля. Это [[клей]].',
'方':'Верхняя перекладина отмечает север. Под ней на оси качается стрелка. Это карманный [[компас]].',
'止':'Длинная черта внизу — след от подошвы. Встань на носки. Какая часть ступни оторвалась от пола? [[пятка|Пятка]].',
'⺕':'Смотри справа налево. С одного края прутья стянуты вместе, с другого расходятся. Это [[метла]].',
'夂':'Снизу скрестились два полоза, над ними виден край ботинка. Так висят на гвозде [[коньки]].',
'云':'Над чашкой пар сначала вьётся, как [[клин]] с загнутым концом, а выше расплывается в две полоски, как [[шпалы]]. Получился [[завиток]].',
'正':'Атлет встал обеими [[пятка|пятками]] на помост. Над головой он держит гриф так ровно, будто там вторая [[земля]]. Это [[штанга]].',
'⺤冖':'Согни пальцы, как [[когти]], и подхвати ими край тонкой ткани. В ладони [[покрывало]] собралось в маленькую [[пригоршня|пригоршню]].',
'冫':'Две крошечные льдинки прилипли к стеклу одна над другой. За ночь на окне выросла [[изморозь]].',
'由':'Длинный [[шест]] торчит из середины чашечки. Взойдёт [[солнце]], лепестки раскроются, и [[бутон]] станет цветком.',
'行':'Слева узкий [[переулок]], справа дорога с поворотом. Между ними можно свернуть в любую сторону. Это [[перекрёсток]].',
'京':'На сувенирный [[маяк]] надели крошечный [[берет]] вместо крыши. На подставке написано, откуда его привезли. Из города [[Киото]].'})
for c in list(C):
 if not any(c in d['components'] for d in outs) and c not in S['components'] and c!='三':print('unknown',c)
def norm(s):return re.sub(r'\[\[([А-ЯЁ][^]|]*)(?=\||\]\])',lambda m:'[['+m[1].lower()+('' if s[m.end()]=='|' else '|'+m[1]),s)
for d in [S,*outs]:
 for c,t in C.items():
  if d is S or c in d['components']:d['components'][c]={'story':t}
 for c,x in d['kanji'].items():
  if c in M:
   m,r=M[c]
   if r:x['reading']=r
   x['meaning']=m;x['hint']=''
   if c=='周':x['reading']='За столом <<шутка>> (しゅう) про квадратные монеты вызвала смех.'
   if c=='申':x.update(r='しん',reading='Дежурная <<шиншилла>> (しん) уже несёт капитану журнал наблюдений.')
   if c=='幸':x['reading']='После работы в саду сеанс <<шиацу>> (しあわせ) стал подарком садовнику.'
   if c=='九':x['reading']='У пруда есть <<QR-код>> (きゅう). Сканируй его и отмечай всех девятерых.'
   if c=='染':x['reading']=x['reading'].replace('(そめ)','(そめる)')
  if c in '側姿橋測':
   for k in ('meaning','hint','reading'):x[k]=norm(x.get(k,''))
for d in inputs:
 for k,ls in d.items():
  for x in ls:
   c=x['c'];key='parts' if k=='kanji' else 'subparts'
   x[key]=[t.split()[0]+' '+names[t.split()[0]] if t.split()[0] in names else t for t in x[key]]
   if k=='components':
    if c in names:x.update(name=names[c],why=N['parts'].get(c,{}).get('why'))
    if c in C:x['old']=S[k][c]['story']
   else:
    if c in names:x['part_name']=names[c]
    if c in M or c in '側姿橋測':x['old']={f:S[k][c].get(f) for f in ('meaning','reading','r')}
for p,d in [(A/'names.json',N),(A/'stories.json',S)]+[(G/f'{k}-{i}.json',v) for k,ls in [('in',inputs),('out',outs)] for i,v in enumerate(ls,1)]:save(p,d)
print(len(M),len(C))

