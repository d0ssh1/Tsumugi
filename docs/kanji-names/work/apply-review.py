from pathlib import Path as P
import re,json,shutil
A=P('kanji-app2');G=P('gloss/r500');B=P('../backup/parts-second-review')
def base(p):
 b=B/p
 if not b.exists():b.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(p,b)
 return b
def load(p):return json.loads(base(p).read_text(encoding='utf8'))
def save(p,v):
 p.write_text(json.dumps(v,ensure_ascii=False,indent=1 if p.parent==G else None,separators=(',',':') if p.name=='names.json' else None),encoding='utf8')
N=load(A/'names.json');S=load(A/'stories.json')
inputs=[load(G/f'in-{i}.json') for i in '12']
outs=[load(G/f'out-{i}.json') for i in '12']
raw=P('review-forms.txt').read_text(encoding='utf8')
u,v=raw.strip().split('\n---\n')
def fmt(s):
 return s.translate(str.maketrans({'[':'[[',']':']]','{':'{{','}':'}}'}))
names={};C={};M={}
for line in u.splitlines():
 c,t,story=line.split('|',2)
 names[c]=t;C[c]=fmt(story)
 if c in N['kanji']:N['kanji'][c]['part']=t
 if c in N['parts']:N['parts'][c].update(name=t,why=re.sub(r'\[(?:[^]|]+\|)?([^]]+)\]',r'\1',story))
C.update({'口小':'Внизу волны окатили каменную башню, как [[душ]]. Наверху открылся квадратный [[рот]] окна. Оттуда светит кораблям [[маяк]].',
'白小':'[[белый|Белый]] столб воды бьёт из земли, словно перевёрнутый [[душ]]. Это [[гейзер]].'})
for line in v.splitlines():
 c=line[0];m,r=line[2:].split(' / ')
 x=S['kanji'][c]
 for out in outs:x=out['kanji'].get(c,x)
 k=x['r']
 if c=='共':r='Вдвоём они рисуют портрет рыжего кота с целым <томат|томатом> в лапах.'
 if c=='恭':r='Даже <попугай Кеша> на спинке кресла поклонился.'
 if c=='長':r='По полу за музыкантом бежит <чау-чау>. У кого из них хвост длиннее?'
 if c=='張':r='Из парика выглянул <чау-чау>. Актёр случайно накрыл им собаку.'
 if c=='帳':r='У <чау-чау> пропала прядь шерсти. Теперь понятно, откуда взялась закладка.'
 if c=='弥':m='На рисунке надпись «[лук|Лук]» видна едва-едва. Ребёнок оставил картинку у [горка|горки] под летним [душ|душем]. Буквы становятся {всё более} бледными.'
 if c=='典':r='У музея даже на майке у <теннисист|теннисиста> вышита рыбка с золотыми плавниками.'
 if c=='訴':m='Из скамейки торчит [щепка]. В книге отзывов уже пятый раз подчёркнуто [слово] «заноза». Сколько ещё придётся {жаловаться}, чтобы скамейку починили?'
 if c=='浅':m='На [черновик] попали [брызги] из ручья. Ты сложил из листа кораблик, но он застрял на дне. Слишком {мелкий} ручей.'
 if c=='農':m='В музее два зала. На одном окне [устрица], знак морских промыслов. На другом [витраж] с пахарем и колосьями. Здесь изучают {земледелие}.'
 r=re.sub('<([^>]+)>',lambda a:'<<'+a[1]+'>> ('+k+')',r)
 M[c]=dict(meaning=fmt(m),reading=r,r=k,hint='')
 assert re.findall(r'\{\{([^}|]+)',M[c]['meaning'])==[N['kanji'][c]['keyword']],c
for line in P('review-fixes.txt').read_text(encoding='utf8').splitlines():
 c=line[0];m,r=line[1:].split(' / ')
 x=M.get(c,S['kanji'][c]);k=x['r']
 M[c]=dict(meaning=fmt(m.strip()) if m.strip() else x['meaning'],hint='',r=k,reading=re.sub('<([^>]+)>',lambda a:'<<'+a[1]+'>> ('+k+')',r))
for line in P('polish.txt').read_text(encoding='utf8').splitlines():
 if not line:continue
 c,t=line.split(' ',1);C[c]=fmt(t)
for data in [S,*outs]:
 for c,text in C.items():
  if c in data['components']:data['components'][c]={'story':text}
 for c,x in M.items():
  if c in data['kanji']:data['kanji'][c]=x
for data in inputs:
 for k,ls in data.items():
  for x in ls:
   c=x['c'];key='parts' if k=='kanji' else 'subparts'
   x[key]=[t.split()[0]+' '+names[t.split()[0]] if t.split()[0] in names else t for t in x[key]]
   if k=='components':
    if c in names:x.update(name=names[c],why=N['parts'].get(c,{}).get('why'))
    if c in C:x['old']=C[c]
   else:
    if c in names:x['part_name']=names[c]
    if c in M:x['old']={f:M[c][f] for f in ('meaning','reading','r')}
for p,d in [(A/'names.json',N),(A/'stories.json',S)]+[(G/f'{k}-{i}.json',v) for k,ls in [('in',inputs),('out',outs)] for i,v in enumerate(ls,1)]:save(p,d)
p=P('img-raw/todo-images.json');q=load(p)
for rows in q.values():
 for row in rows:
  if row[0] in names:row[1]=names[row[0]]
save(p,q)
p=A/'index.html';base(p);html=p.read_text(encoding='utf8')
for c in names:
 html=re.sub('"'+c+r'": "img/[^"]+\.webp", ','',html)
p.write_text(html,encoding='utf8')
print(len(names),len(M),len(C))
