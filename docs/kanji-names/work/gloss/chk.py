import json
inp=json.load(open('in-kanji-2.json',encoding='utf-8'))
rows=[l.rstrip('\n').split('|') for l in open('k2.txt',encoding='utf-8') if l.strip()]
n=lambda s:s.lower().replace('ё','е')
res={n(x.strip()) for x in open('reserved-components.txt',encoding='utf-8') if x.strip()}
own={'白':'белый','門':'ворота','竹':'бамбук','王':'король','玉':'жемчуг','天':'небо','火':'огонь','戸':'дверь','馬':'лошадь'}
kres={n(x) for x in "дерево,рот,солнце,один,земля,десять,крест,восемь,почва,глаз,большой,луна,человек,рука,вода,огонь,сердце,женщина,ребёнок,гора,река,поле,сила,слово,нить,золото,камень,рис,бамбук,дверь,ворота,дождь,лошадь,птица,рыба,собака,корова,овца,насекомое,меч,лук,стрела,белый,король,жемчуг,небо,путь".split(',')}
assert len(rows)==len(inp),(len(rows),len(inp))
out=[];seen={}
for k,r in zip(inp,rows):
  assert k['c']==r[0],(k['c'],r[0])
  o={'c':r[0],'keyword':r[1],'alt':[a for a in r[2].split(';') if a]}
  if len(r)>3: o['part']=r[3]
  out.append(o)
  for nm in [r[1]]+([r[3]] if len(r)>3 else []):
    x=n(nm)
    if x in seen: print('DUP',r[0],nm,seen[x])
    seen[x]=r[0]
    if x in res: print('RESC',r[0],nm)
    if x in kres and own.get(r[0])!=nm: print('RESK',r[0],nm)
json.dump(out,open('out-kanji-2.json','w',encoding='utf-8'),ensure_ascii=False,indent=1)
print(len(out),'ok')
