exec(open('finish-parts.py',encoding='utf8').read().split("for c,t,w in")[0].replace('third','folding'))
N['parts']['攵'].update(name='складной стул',why='Две ножки крест-накрест, над ними сиденье. Слева выступает короткая спинка.',confusable=['又','夂'])
N['parts'].setdefault('又',{'name':'табурет','why':'Скрещённые ножки без спинки.'})['confusable']=list(dict.fromkeys(N['parts'].get('又',{}).get('confusable',[])+['攵']))
N['parts']['育+攵']['why']='Взрослый поставил ребёнку складной стул и помогает ему сесть.'
C={'攵':'У табурета две ножки крест-накрест и сиденье. Видишь короткую спинку слева? С ней получается [[складной стул]].',
'敬':'У входа в зал стоит [[складной стул]] для ветерана. Два солдата встречают его, отвечая на [[поклон]]. Это [[почётный караул]].'}
M={}
for line in P('folding.txt').read_text(encoding='utf8').strip().splitlines():
 c=line[0];m,r=line[2:].split(' / ')
 for f,w in [('п','складном стуле'),('р','складного стула'),('т','складным стулом'),('','')]:
  m=m.replace('[@'+f+']','[складной стул'+('|'+w if f else '')+']')
 m=m.replace('[','[[').replace(']',']]').replace('{','{{').replace('}','}}')
 assert re.findall(r'\{\{([^}|]+)',m)==[N['kanji'][c]['keyword']],c
 old=S['kanji'][c]
 for out in outs:old=out['kanji'].get(c,old)
 kana=old['r']
 r=re.sub('<([^>]+)>',lambda a:'<<'+a[1]+'>> ('+kana+')',r)
 M[c]=dict(meaning=m,hint='',reading=r,r=kana)
for d in [S,*outs]:
 for c,t in C.items():
  if c in d['components']:d['components'][c]={'story':t}
 for c,x in M.items():
  if c in d['kanji']:d['kanji'][c]=x
for d in inputs:
 for k,ls in d.items():
  for x in ls:
   c=x['c'];key='parts' if k=='kanji' else 'subparts'
   x[key]=[t.replace('攵 кнут','攵 складной стул') for t in x[key]]
   if k=='components':
    if c=='攵':x.update(name='складной стул',why=N['parts'][c]['why'])
    if c in C:x['old']=C[c]
   elif c in M:x['old']={f:M[c][f] for f in ('meaning','reading','r')}
for p,d in [(A/'names.json',N),(A/'stories.json',S)]+[(G/f'{k}-{i}.json',v) for k,ls in [('in',inputs),('out',outs)] for i,v in enumerate(ls,1)]:save(p,d)
print(len(M))

