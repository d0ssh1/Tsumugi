"""One-off editorial release. Stage from the preserved baseline. Never overwrite later edits silently."""
from pathlib import Path
import re,json,shutil,hashlib,sys
D=Path(__file__).resolve().parent
R=D.parent;A=R/'work/kanji-app2';G=R/'work/gloss/r500';B=R/'backup/close-2026-12-15'
def read(p):return json.loads(p.read_text(encoding='utf8'))
def base(p):
 b=B/p.relative_to(R)
 if not b.exists():
  b.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(p,b)
 return b
def src(p):return read(base(p))
def fmt(s):return s.translate(str.maketrans({'[':'[[',']':']]','{':'{{','}':'}}'}))
def display(s):return re.sub(r'\[\[(?:[^]|]+\|)?([^]]+)\]\]',r'\1',s)
n=src(A/'names.json');s=src(A/'stories.json');ov=src(A/'overrides.json')
ins=[src(G/f'in-{i}.json') for i in '12'];outs=[src(G/f'out-{i}.json') for i in '12']
o={c:x for t in outs for c,x in t['kanji'].items()}
d=s['components'];ks=s['kanji'];prior=src(D/'parts.json')
def name(c):return n['kanji'].get(c,{}).get('part') or n['kanji'].get(c,{}).get('keyword') or n['parts'].get(c,{}).get('name')
def marks(s):return {x.casefold() for x in re.findall(r'\[\[([^]|]+)',s)}
assert len(o)==500
for p in [A/'index.html',A/'review.html',R/'review.html',D/'composition.json',D/'final-check.json',D/'parts.py',D/'final-check.py',R/'work/test-panel.py']:base(p)
solutions=[read(D/f'solve-{c}.json') for c in 'abc']
lamp=read(D/'lamp.json')
reasons={};new={};components={};changed=set()
for sol in solutions:
 ov.update(sol['overrides']);reasons.update(sol['reasons'])
 for k,v in sol['parts'].items():new.setdefault(k,v)
 for c,x in sol.get('kanji',{}).items():
  assert c in o
  o[c]={f:x[f] for f in ('meaning','r','reading','hint')}
  changed.add(c)
 components.update(sol.get('components',{}))
for k,v in new.items():
 assert not name(k),k
 n['parts'][k]=dict(name=v['name'],why=v['why'])
 components[k]=v['story'];n['wholeParts'].append(k)
for k,x in lamp['kanji'].items():
 (o if k in o else ks)[k]=x
 changed.add(k)
components.update(lamp['components'])
renames={**lamp['names'],'予':'подъёмный кран','介':'дом на сваях','凶':'отметка','弔':'флагшток'}
for c,t in renames.items():
 if c in n['kanji']:n['kanji'][c]['part']=t
 if c in n['parts']:n['parts'][c]['name']=t
for line in (D/'close-components.txt').read_text(encoding='utf8').splitlines():
 if not line:continue
 c,st=line.split(' ',1);components[c]=fmt(st)
components.update({'耂':'Из [[почва|почвы]] на склоне [[горка|горки]] торчит трость. На неё опирается [[старик]].',
 '3+6+':'Видишь, как две черты сходятся у ладони? За выступ удобно взяться. Это [[рукоять]].',
 '龹':'Середину перетянули двумя ремнями. По краям из свёрнутого одеяла торчат уголки. Это походная [[скатка]].',
 '𠂢':'Вниз по склону бегут тонкие [[ручейки]]. Посмотри, как они разветвляются у подножия.',
 '丩':'Длинная линия загибается на конце. Осьминог обвил ею опору. Это [[щупальце]].'})
for c in ('3+6+','龹','𠂢','丩'):
 if c not in n['wholeParts']:n['wholeParts'].append(c)
for c,t in components.items():
 d[c]={'story':t}
 if c in n['parts'] and (c in renames or c in prior['pending']):n['parts'][c]['why']=display(t)
for k,t in {'なん':'банан','へん':'хендмейд','ぎょう':'гёдза','ぎん':'Гиннесс','にし':'ниша','くち':'куча','まち':'матчи','むら':'мурашки','かぶ':'Кабул','あし':'Ашан','あた':'атас','あたま':'атаман','さま':'самовар','ちょう':'чёлка','はん':'хан','だん':'данные'}.items():
 n['readings'][k]={'anchor':t,'why':{'なん':'Последний слог слова «банан» напоминает なん.','ちょう':'Начало «чё-» напоминает ちょ. В ちょう гласный тянется дольше.','ぎょう':'Начало слова «гёдза» с удлинённым гласным.','まち':'Слитное «тч» в слове «матчи» напоминает ち.','かぶ':'Первые два слога без конечного «л».'}.get(k,'')}
for line in (D/'close-stories.txt').read_text(encoding='utf8').splitlines():
 if not line:continue
 c=line[0];m,r=line[1:].split(' /',1)
 x=o.get(c) or ks[c]
 if m.strip():x.update(meaning=fmt(m.strip()),hint='')
 if r.strip():x['reading']=re.sub(r'<([^>]+)>',lambda a:'<<'+a[1]+'>> ('+x['r']+')',r.strip())
 changed.add(c)
o['断'].update(meaning='Плотник оставил на столе [[угольник]] и [[топор]]. Из мешка сыплется [[рис]]. Пора {{пресекать}} привычку мастера устраивать мастерскую на кухне.',hint='')
o['県']['hint']='Найди на карте пляж внутри границы.'
o['半']['reading']='За завтраком даже <<хан>> (はん) делит хлеб поровну с пастухом.'
o['挙']['reading']='«<<«Клёво!»|Клёво!>>» (きょ) — закричали дети, когда огромная рыба поднялась над площадью.'
for c,x in o.items():
 if c in changed and x.get('hint') and re.search(r'гарпун|уголок|копь[яёе]|кольчуг|пророк|катафалк|тростник',x['hint'],re.I):x['hint']=''
 if c in '一日会目手長業変何村与足銀口町株頭様辺':x['hint']=''
exec(compile((D/'close-extra.py').read_text(encoding='utf8'),'close-extra.py','exec'))
ks.update(o)
for t in outs:
 for c in t['kanji']:t['kanji'][c]=ks[c]
 for c in t['components']:t['components'][c]=d[c]
for data in ins:
 for k,ls in data.items():
  for x in ls:
   c=x['c'];field='parts' if k=='kanji' else 'subparts'
   ids=list(ov[c]) if c in ov else [p.split(' ',1)[0] for p in x[field]]
   x[field]=[j+' '+str(name(j)) for j in ids]
   assert all(name(j) for j in ids),(c,ids)
   if k=='components':
    x['name']=name(c);x['why']=n['parts'].get(c,{}).get('why')
    if c in components:x['old']=d[c]['story']
   else:
    if c in ov:x['whole']=False
    x['part_name']=n['kanji'][c].get('part')
    for el in x.get('on',[]):
     canon=''.join(chr(ord(j)-96) if 'ァ'<=j<='ヶ' else j for j in el['r'])
     el['anchor']=n['readings'].get(canon,{}).get('anchor')
    if c in changed or c in renames:x['old']={f:ks[c].get(f) for f in ('meaning','reading','r')}
   text=d[c]['story'] if k=='components' else ks[c]['meaning']
   missing=({name(j).casefold() for j in ids}|({name(c).casefold()} if k=='components' else set()))-marks(text)
   if missing:print('MISSING',c,missing)
for c,x in o.items():
 if re.findall(r'\{\{([^}|]+)',x['meaning'])!=[n['kanji'][c]['keyword']]:print('KEY',c,x['meaning'][:80])
 r=x['r'];anchor=n['readings'].get(r,{}).get('anchor')
 if not anchor or re.findall(r'<<([^>|]+)',x['reading'])!=[anchor]:print('ANCHOR',c,r,anchor,x['reading'][:72])
for key,old in [('殳','копьё'),('𠦝','тростник'),('予','пророк'),('介','кольчуга'),('凶','злодей'),('弔','катафалк')]:
 for kind,v in s.items():
  for c,x in v.items():
   if old in marks(str(x)):print('OLD',key,kind,c)
print('pending left',set(prior['pending'])-set(components))
print('new',len(new),'overrides',len(ov),'stories',len(changed))
data={A/'names.json':n,A/'stories.json':s,A/'overrides.json':ov}
for key,ls in [('in',ins),('out',outs)]:
 for i,obj in enumerate(ls,1):data[G/f'{key}-{i}.json']=obj
queue=R/'work/img-raw/todo-images.json';q=src(queue)
for ls in q.values():
 for x in ls:
  if x[0] in renames:x[1]=renames[x[0]]
data[queue]=q
exec(compile((D/'close-review.py').read_text(encoding='utf8'),'close-review.py','exec'))
if '--apply' in sys.argv:
 for path,val in data.items():
  assert '--rebuild' in sys.argv or not path.exists() or path.read_bytes()==base(path).read_bytes(), path
 for path,val in data.items():
  indent=1 if path.parent==G else 2 if path.name=='overrides.json' else None
  path.write_text(json.dumps(val,indent=indent,ensure_ascii=False,separators=(',',':') if path.name=='names.json' else None),encoding='utf8')

